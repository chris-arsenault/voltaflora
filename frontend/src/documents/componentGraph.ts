import type { Patch } from "../engine/model";
import {
  extractKitBusEffect,
  extractSendEffect,
  hasEffectModules,
  normalizeEffectRack,
  SEND_BUSES,
  type SendBus,
} from "../library/effectRack";
import { normalizePureInstrument } from "../library/instrumentRack";
import {
  agentTextToDocument,
  documentToAgentText,
  fromBase64Url,
  gunzipText,
  gzipText,
  sha256HexFromText,
  toBase64Url,
} from "./agentGzip";
import {
  COMPONENT_ROLES,
  DOCUMENT_KINDS,
  type ComponentRole,
  type DocumentKind,
} from "./documentKinds";

export interface ComponentRef {
  role: ComponentRole;
  slot: number;
  childSha256: string;
}

export interface ComponentRecord {
  sha256: string;
  kind: DocumentKind;
  ownBytesB64: string;
  rawSize: number;
  refs: ComponentRef[];
}

export interface ComponentBundle {
  version: 2;
  rootSha256: string;
  name: string;
  components: ComponentRecord[];
}

export function sortComponentRefs(refs: ComponentRef[]): ComponentRef[] {
  return [...refs].sort((a, b) => {
    const ra = COMPONENT_ROLES.indexOf(a.role);
    const rb = COMPONENT_ROLES.indexOf(b.role);
    return ra !== rb ? ra - rb : a.slot - b.slot;
  });
}

function assertNoEmbeddedPcm(doc: Record<string, unknown>): void {
  const json = JSON.stringify(doc);
  if (json.includes('"data:audio/')) {
    throw Error("Embedded PCM audio data URLs cannot be uploaded to the catalog.");
  }
}

interface DecomposeContext {
  bySha: Map<string, ComponentRecord>;
}

async function addComponentFromDoc(
  ctx: DecomposeContext,
  kind: DocumentKind,
  doc: Record<string, unknown>,
  refs: ComponentRef[] = []
): Promise<string> {
  const canonicalText = documentToAgentText({ ...doc, kind }, "Component");
  const sha256 = await sha256HexFromText(canonicalText);
  if (!ctx.bySha.has(sha256)) {
    const rawSize = new TextEncoder().encode(canonicalText).byteLength;
    const gz = await gzipText(canonicalText);
    ctx.bySha.set(sha256, {
      sha256,
      kind,
      ownBytesB64: toBase64Url(gz),
      rawSize,
      refs: sortComponentRefs(refs),
    });
  }
  return sha256;
}

function isMultiModuleSynthPad(pad: Record<string, unknown>): boolean {
  const patch = pad.patch as Patch | undefined;
  if (!patch || !Array.isArray(patch.nodes)) return false;
  const userNodes = patch.nodes.filter((n) => n.t !== "out" && n.t !== "instout");
  return userNodes.length > 1 || (userNodes.length === 1 && userNodes[0].t !== "sampler");
}

async function decomposeKitChildren(
  ctx: DecomposeContext,
  kit: Record<string, unknown>
): Promise<ComponentRef[]> {
  const refs: ComponentRef[] = [];
  const pads = Array.isArray(kit.pads) ? (kit.pads as Array<Record<string, unknown>>) : [];
  for (let slot = 0; slot < pads.length; slot++) {
    const pad = pads[slot];
    if (!isMultiModuleSynthPad(pad)) continue;
    const patch = pad.patch as Patch;
    const sha = await addComponentFromDoc(ctx, "patch", {
      kind: "patch",
      version: 1,
      name: patch.name || `Pad ${slot + 1}`,
      patch: normalizePureInstrument(patch),
    });
    refs.push({ role: "kit_pad", slot, childSha256: sha });
  }
  const bus = kit.bus as Patch | undefined;
  if (bus && hasEffectModules(bus)) {
    const fx = extractKitBusEffect(kit, bus.name || "Kit Bus");
    const sha = await addComponentFromDoc(ctx, "fx", {
      kind: "fx",
      version: 1,
      name: fx.name || "Kit Bus",
      fx: normalizeEffectRack(fx),
    });
    refs.push({ role: "kit_bus", slot: 0, childSha256: sha });
  }
  return refs;
}

async function decomposeSketchNoteSlot(
  ctx: DecomposeContext,
  sketch: Record<string, unknown>,
  row: unknown[],
  track: Record<string, unknown> | undefined,
  slot: number
): Promise<ComponentRef | null> {
  if (row.length === 0 && !track) return null;
  const notesPayload: Record<string, unknown> = {
    bars: sketch.bars,
    meter: sketch.meter,
    notes: [row],
  };
  if (track) notesPayload.patterns = track.patterns;
  const sha = await addComponentFromDoc(ctx, "notes", {
    kind: "notes",
    name: `Track ${slot + 1}`,
    notes: notesPayload,
  });
  return { role: "notes_track", slot, childSha256: sha };
}

async function decomposeSketchChildren(
  ctx: DecomposeContext,
  sketch: Record<string, unknown>
): Promise<ComponentRef[]> {
  const refs: ComponentRef[] = [];
  const notesRows = Array.isArray(sketch.notes) ? sketch.notes : [];
  const tracks = Array.isArray(sketch.tracks) ? sketch.tracks : [];
  const count = Math.max(1, tracks.length, notesRows.length);
  for (let slot = 0; slot < count; slot++) {
    const row = Array.isArray(notesRows[slot]) ? notesRows[slot] : [];
    const ref = await decomposeSketchNoteSlot(
      ctx,
      sketch,
      row,
      tracks[slot] as Record<string, unknown> | undefined,
      slot
    );
    if (ref) refs.push(ref);
  }
  if (Array.isArray(sketch.drums) && sketch.drums.length > 0) {
    const drumsPayload: Record<string, unknown> = {
      bars: sketch.bars,
      meter: sketch.meter,
      drums: sketch.drums,
    };
    if (sketch.drumPatterns) drumsPayload.drumPatterns = sketch.drumPatterns;
    const sha = await addComponentFromDoc(ctx, "drums", {
      kind: "drums",
      name: "Drums",
      drums: drumsPayload,
    });
    refs.push({ role: "drums_track", slot: 0, childSha256: sha });
  }
  return refs;
}

async function decomposeProjectPatches(
  ctx: DecomposeContext,
  doc: Record<string, unknown>,
  refs: ComponentRef[]
): Promise<void> {
  const mainPatch = doc.patch as Patch | undefined;
  if (mainPatch) {
    const sha = await addComponentFromDoc(ctx, "patch", {
      kind: "patch",
      name: mainPatch.name || "Instrument 1",
      patch: normalizePureInstrument(mainPatch),
    });
    refs.push({ role: "inst_a", slot: 0, childSha256: sha });
  }
  if (doc.alternate) {
    const alt = doc.alternate as Patch;
    const sha = await addComponentFromDoc(ctx, "patch", {
      kind: "patch",
      name: alt.name || "Instrument 1 B",
      patch: normalizePureInstrument(alt),
    });
    refs.push({ role: "inst_b", slot: 0, childSha256: sha });
  }
  const layers = Array.isArray(doc.layers) ? (doc.layers as Array<Record<string, unknown>>) : [];
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const sha = await addComponentFromDoc(ctx, "patch", {
      kind: "patch",
      name: String(layer.name || `Instrument ${i + 2}`),
      patch: normalizePureInstrument(layer as unknown as Patch),
    });
    refs.push({ role: "inst_a", slot: i + 1, childSha256: sha });
  }
}

async function decomposeProjectSends(
  ctx: DecomposeContext,
  mainPatch: Patch | undefined,
  refs: ComponentRef[]
): Promise<void> {
  if (!mainPatch) return;
  for (let s = 0; s < SEND_BUSES.length; s++) {
    const bus: SendBus = SEND_BUSES[s];
    const fx = extractSendEffect(mainPatch as never, bus);
    if (!fx || !hasEffectModules(fx)) continue;
    const sha = await addComponentFromDoc(ctx, "fx", {
      kind: "fx",
      name: fx.name || `Send ${bus}`,
      fx: normalizeEffectRack(fx),
    });
    refs.push({ role: "send_fx", slot: s, childSha256: sha });
  }
}

async function decomposeProjectChildren(
  ctx: DecomposeContext,
  doc: Record<string, unknown>
): Promise<ComponentRef[]> {
  const refs: ComponentRef[] = [];
  await decomposeProjectPatches(ctx, doc, refs);
  await decomposeProjectSends(ctx, doc.patch as Patch | undefined, refs);
  if (doc.kit) {
    const kit = doc.kit as Record<string, unknown>;
    const kitRefs = await decomposeKitChildren(ctx, kit);
    const kitSha = await addComponentFromDoc(
      ctx,
      "kit",
      { kind: "kit", name: String(kit.kitName || "Kit"), kit },
      kitRefs
    );
    refs.push({ role: "kit", slot: 0, childSha256: kitSha });
  }
  if (doc.sketch && typeof doc.sketch === "object") {
    const sketchObj = doc.sketch as Record<string, unknown>;
    const sketchRefs = await decomposeSketchChildren(ctx, sketchObj);
    const sketchSha = await addComponentFromDoc(
      ctx,
      "sketch",
      { kind: "sketch", name: String(sketchObj.sketchName || "Sequence"), sketch: sketchObj },
      sketchRefs
    );
    refs.push({ role: "sketch", slot: 0, childSha256: sketchSha });
  }
  return refs;
}

export async function decomposeDocument(doc: Record<string, unknown>): Promise<ComponentBundle> {
  assertNoEmbeddedPcm(doc);
  const kind = String(doc.kind) as DocumentKind;
  if (!DOCUMENT_KINDS.includes(kind)) throw Error("Unsupported document kind: " + String(doc.kind));
  const ctx: DecomposeContext = { bySha: new Map() };
  let refs: ComponentRef[] = [];
  if (kind === "project") refs = await decomposeProjectChildren(ctx, doc);
  else if (kind === "kit" && doc.kit) {
    refs = await decomposeKitChildren(ctx, doc.kit as Record<string, unknown>);
  } else if (kind === "sketch" && doc.sketch) {
    refs = await decomposeSketchChildren(ctx, doc.sketch as Record<string, unknown>);
  }

  const rootSha256 = await addComponentFromDoc(ctx, kind, doc, refs);
  const name = typeof doc.name === "string" && doc.name.trim() ? doc.name : "Untitled";
  return {
    version: 2,
    rootSha256,
    name,
    components: [...ctx.bySha.values()],
  };
}

export async function composeDocument(
  bundle: ComponentBundle,
  targetSha256: string = bundle.rootSha256,
  titleOverride?: string
): Promise<Record<string, unknown>> {
  const target = bundle.components.find((c) => c.sha256 === targetSha256);
  if (!target) throw Error("Component missing from bundle: " + targetSha256);
  const text = await gunzipText(fromBase64Url(target.ownBytesB64));
  return agentTextToDocument(text, titleOverride ?? bundle.name);
}
