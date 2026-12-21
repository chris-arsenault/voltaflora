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

interface ProjectInstrument {
  patch?: Patch;
  alternate?: Patch;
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

type Row = Record<string, unknown>;

function hasMelody(track: Row): boolean {
  return Boolean(track.patterns) || (Array.isArray(track.notes) && track.notes.length > 0);
}

function hasDrumHits(drums: Row): boolean {
  if (drums.drumPatterns) return true;
  const rows = Array.isArray(drums.drums) ? (drums.drums as Row[]) : [];
  return rows.some((row) => Array.isArray(row.hits) && row.hits.length > 0);
}

// Note rows are the main instrument followed by one track per extra instrument.
// Each row document carries the sequence length and meter it plays against.
async function decomposeSketchChildren(
  ctx: DecomposeContext,
  sketch: Row
): Promise<ComponentRef[]> {
  const refs: ComponentRef[] = [];
  const time = { bars: sketch.bars, meter: sketch.meter };
  const extras = Array.isArray(sketch.tracks) ? (sketch.tracks as Row[]) : [];
  const tracks = [sketch.notes as Row | undefined, ...extras];
  for (let slot = 0; slot < tracks.length; slot++) {
    const track = tracks[slot];
    if (!track || !hasMelody(track)) continue;
    const name = `Track ${slot + 1}`;
    const sha = await addComponentFromDoc(ctx, "notes", {
      kind: "notes",
      name,
      ...time,
      notes: { ...track, notesName: name },
    });
    refs.push({ role: "notes_track", slot, childSha256: sha });
  }
  const drums = sketch.drums as Row | undefined;
  if (drums && hasDrumHits(drums)) {
    const sha = await addComponentFromDoc(ctx, "drums", {
      kind: "drums",
      name: "Drums",
      ...time,
      drums: { ...drums, drumsName: "Drums" },
    });
    refs.push({ role: "drums_track", slot: 0, childSha256: sha });
  }
  return refs;
}

async function addPatchComponent(ctx: DecomposeContext, patch: Patch, name: string) {
  return addComponentFromDoc(ctx, "patch", {
    kind: "patch",
    name: patch.name || name,
    patch: normalizePureInstrument(patch),
  });
}

async function decomposeProjectPatches(
  ctx: DecomposeContext,
  doc: Record<string, unknown>,
  refs: ComponentRef[]
): Promise<void> {
  const extras = Array.isArray(doc.instruments) ? (doc.instruments as ProjectInstrument[]) : [];
  const instruments: ProjectInstrument[] = [
    { patch: doc.patch as Patch | undefined, alternate: doc.alternate as Patch | undefined },
    ...extras,
  ];
  for (let slot = 0; slot < instruments.length; slot++) {
    const { patch, alternate } = instruments[slot];
    const label = `Instrument ${slot + 1}`;
    if (patch) {
      refs.push({ role: "inst_a", slot, childSha256: await addPatchComponent(ctx, patch, label) });
    }
    if (alternate) {
      const childSha256 = await addPatchComponent(ctx, alternate, `${label} B`);
      refs.push({ role: "inst_b", slot, childSha256 });
    }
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
