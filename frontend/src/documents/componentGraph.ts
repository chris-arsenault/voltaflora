import type { Note, Patch } from "../engine/model";
import {
  extractKitBusEffect,
  extractSendEffect,
  hasEffectModules,
  normalizeEffectRack,
  SEND_BUSES,
  type SendBus,
} from "../library/effectRack";
import { normalizePureInstrument } from "../library/instrumentRack";
import { normalSend, sends } from "../library/sketch";
import {
  classifyPadPatch,
  encodeKitComposite,
  encodeSketchComposite,
  type KitPadHeader,
} from "./componentPack";
import { buildProjectMixerHeader, encodeProjectComposite } from "./componentProjectPack";
import { labels } from "./documents";
import { encodeShareBytes } from "./shareCodec";
import { assertNoEmbeddedPcm, DOCUMENT_KINDS, type ShareDocumentKind } from "./shareRegistry";
import { COMPONENT_ROLES, type ComponentRole } from "./shareSchema";
import { deflateBytes, toBase64Url } from "./shareStream";
export { composeDocument } from "./componentCompose";

export interface ComponentRef {
  role: ComponentRole;
  slot: number;
  childSha256: string;
}

export interface ComponentRecord {
  sha256: string;
  kind: ShareDocumentKind;
  ownBytesB64: string;
  rawSize: number;
  refs: ComponentRef[];
}

export interface ComponentBundle {
  version: 1;
  rootSha256: string;
  name: string;
  components: ComponentRecord[];
}

const HASH_MAGIC = [0x56, 0x43, 0x01] as const; // "VC\x01"

function hexFromBytes(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function bytesFromHex(hex: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw Error("Invalid SHA-256 hex digest");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function sortComponentRefs(refs: ComponentRef[]): ComponentRef[] {
  return [...refs].sort((a, b) => {
    const ra = COMPONENT_ROLES.indexOf(a.role);
    const rb = COMPONENT_ROLES.indexOf(b.role);
    return ra !== rb ? ra - rb : a.slot - b.slot;
  });
}

export async function computeComponentSha256(
  kind: ShareDocumentKind,
  rawOwnBytes: Uint8Array,
  refs: ComponentRef[]
): Promise<string> {
  const sorted = sortComponentRefs(refs);
  const totalLen = 4 + 4 + rawOwnBytes.byteLength + 2 + sorted.length * 34;
  const preimage = new Uint8Array(totalLen);
  const view = new DataView(preimage.buffer);
  preimage[0] = HASH_MAGIC[0];
  preimage[1] = HASH_MAGIC[1];
  preimage[2] = HASH_MAGIC[2];
  preimage[3] = DOCUMENT_KINDS.indexOf(kind);
  view.setUint32(4, rawOwnBytes.byteLength, true);
  preimage.set(rawOwnBytes, 8);
  let pos = 8 + rawOwnBytes.byteLength;
  view.setUint16(pos, sorted.length, true);
  pos += 2;
  for (const ref of sorted) {
    const roleIdx = COMPONENT_ROLES.indexOf(ref.role);
    if (roleIdx < 0) throw Error("Unknown component role " + ref.role);
    preimage[pos++] = roleIdx;
    preimage[pos++] = ref.slot & 0xff;
    preimage.set(bytesFromHex(ref.childSha256), pos);
    pos += 32;
  }
  const digest = await crypto.subtle.digest("SHA-256", preimage);
  return hexFromBytes(new Uint8Array(digest));
}

function sortNoteArray(notes: Note[]): Note[] {
  return [...notes].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
}

function canonicalizeNotesPiece(piece: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(piece);
  delete copy.notesName;
  if (copy.patterns && typeof copy.patterns === "object") {
    const pat = copy.patterns as { order: number[]; bank: Record<string, Note[]> };
    const sortedBank: Record<string, Note[]> = {};
    for (const k of Object.keys(pat.bank).sort((a, b) => Number(a) - Number(b))) {
      sortedBank[k] = sortNoteArray(pat.bank[k]);
    }
    copy.patterns = { order: [...pat.order], bank: sortedBank };
  } else if (Array.isArray(copy.notes)) {
    copy.notes = sortNoteArray(copy.notes as Note[]);
  }
  return copy;
}

function canonicalizeDrumsPiece(piece: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(piece);
  delete copy.drumsName;
  return copy;
}

function canonicalizePurePatch(raw: Patch): Patch {
  const pure = normalizePureInstrument(raw);
  pure.name = "_";
  pure.label = "_";
  delete pure.muted;
  delete pure.solo;
  delete pure.track;
  return pure;
}

function canonicalizePureFx(raw: Patch): Patch {
  const fx = normalizeEffectRack(raw);
  fx.name = "_";
  fx.label = "_";
  return fx;
}

class BundleCollector {
  private readonly records = new Map<string, ComponentRecord>();
  private readonly ordered: ComponentRecord[] = [];

  async add(
    kind: ShareDocumentKind,
    rawOwnBytes: Uint8Array,
    refs: ComponentRef[]
  ): Promise<string> {
    const sortedRefs = sortComponentRefs(refs);
    const sha256 = await computeComponentSha256(kind, rawOwnBytes, sortedRefs);
    if (!this.records.has(sha256)) {
      const compressed = await deflateBytes(rawOwnBytes);
      const rec: ComponentRecord = {
        sha256,
        kind,
        ownBytesB64: toBase64Url(compressed),
        rawSize: rawOwnBytes.byteLength,
        refs: sortedRefs,
      };
      this.records.set(sha256, rec);
      this.ordered.push(rec);
    }
    return sha256;
  }

  finish(rootSha256: string, name: string): ComponentBundle {
    return { version: 1, rootSha256, name, components: [...this.ordered] };
  }
}

async function addPatchLeaf(c: BundleCollector, patch: Patch): Promise<string> {
  const doc = { voltaflora: 1, kind: "patch", name: "_", patch: canonicalizePurePatch(patch) };
  return c.add("patch", encodeShareBytes(doc), []);
}

async function addFxLeaf(c: BundleCollector, fx: Patch): Promise<string> {
  const doc = { voltaflora: 1, kind: "fx", name: "_", fx: canonicalizePureFx(fx) };
  return c.add("fx", encodeShareBytes(doc), []);
}

async function addNotesLeaf(
  c: BundleCollector,
  bars: number,
  meter: number[],
  notes: Record<string, unknown>
): Promise<string> {
  const doc = {
    voltaflora: 1,
    kind: "notes",
    name: "_",
    bars,
    meter,
    notes: canonicalizeNotesPiece(notes),
  };
  return c.add("notes", encodeShareBytes(doc), []);
}

async function addDrumsLeaf(
  c: BundleCollector,
  bars: number,
  meter: number[],
  drums: Record<string, unknown>
): Promise<string> {
  const doc = {
    voltaflora: 1,
    kind: "drums",
    name: "_",
    bars,
    meter,
    drums: canonicalizeDrumsPiece(drums),
  };
  return c.add("drums", encodeShareBytes(doc), []);
}

async function addSketchComposite(
  c: BundleCollector,
  sketch: Record<string, unknown>
): Promise<string> {
  const bars = sketch.bars as number;
  const meter = sketch.meter as [number, number];
  const mainNotes = sketch.notes as Record<string, unknown>;
  const extraTracks = (sketch.tracks as Array<Record<string, unknown>> | undefined) ?? [];
  const allTracks = [mainNotes, ...extraTracks];
  const refs: ComponentRef[] = [];
  const trackNames: string[] = [];
  for (let idx = 0; idx < allTracks.length; idx++) {
    const tr = allTracks[idx];
    trackNames.push(typeof tr.notesName === "string" ? tr.notesName : "");
    const sha = await addNotesLeaf(c, bars, meter, tr);
    refs.push({ role: "notes_track", slot: idx, childSha256: sha });
  }
  const drumsPiece = sketch.drums as Record<string, unknown>;
  const drumsSha = await addDrumsLeaf(c, bars, meter, drumsPiece);
  refs.push({ role: "drums_track", slot: 0, childSha256: drumsSha });
  const raw = encodeSketchComposite({
    bars,
    meter,
    bpm: sketch.bpm as number,
    trackNames,
    drumsName: typeof drumsPiece.drumsName === "string" ? drumsPiece.drumsName : undefined,
    swing: sketch.swing as { feel: string; amount: number } | undefined,
    loop: sketch.loop as [number, number] | undefined,
    scratch: sortNoteArray((sketch.scratch as Note[] | undefined) ?? []),
    loops: sketch.loops as Array<{ notes: Note[]; lanes: import("../engine/model").Lane[] }>,
  });
  return c.add("sketch", raw, refs);
}

async function addKitComposite(c: BundleCollector, kit: Record<string, unknown>): Promise<string> {
  const rawPads = kit.pads as Array<{
    patch: Patch;
    level: number;
    pan: number;
    gate: number;
    choke: number;
  }>;
  const refs: ComponentRef[] = [];
  const pads: KitPadHeader[] = [];
  for (let idx = 0; idx < rawPads.length; idx++) {
    const pad = rawPads[idx];
    const storage = classifyPadPatch(pad.patch);
    if (storage.mode === 2) {
      const sha = await addPatchLeaf(c, pad.patch);
      refs.push({ role: "kit_pad", slot: idx, childSha256: sha });
    }
    pads.push({
      name: pad.patch.name || "Pad " + (idx + 1),
      level: pad.level,
      pan: pad.pan,
      gate: pad.gate,
      choke: pad.choke,
      storage,
    });
  }
  const busPatch = kit.bus as Patch | undefined;
  const hasBusFx = hasEffectModules(busPatch);
  if (hasBusFx) {
    const busSha = await addFxLeaf(c, extractKitBusEffect(kit));
    refs.push({ role: "kit_bus", slot: 0, childSha256: busSha });
  }
  const raw = encodeKitComposite({
    hasBusFx,
    busName: busPatch?.name || "Kit bus",
    pads,
  });
  return c.add("kit", raw, refs);
}

async function addProjectInstruments(
  c: BundleCollector,
  doc: Record<string, unknown>,
  refs: ComponentRef[]
): Promise<void> {
  const mainPatch = doc.patch as Patch;
  const extra =
    (doc.instruments as Array<{ patch: Patch; bank?: string; alternate?: Patch }>) ?? [];
  const mainSha = await addPatchLeaf(c, mainPatch);
  refs.push({ role: "inst_a", slot: 0, childSha256: mainSha });
  if (doc.alternate) {
    const alt0Sha = await addPatchLeaf(c, doc.alternate as Patch);
    refs.push({ role: "inst_b", slot: 0, childSha256: alt0Sha });
  }
  for (let i = 0; i < extra.length; i++) {
    const slot = i + 1;
    const shaA = await addPatchLeaf(c, extra[i].patch);
    refs.push({ role: "inst_a", slot, childSha256: shaA });
    if (extra[i].alternate) {
      const shaB = await addPatchLeaf(c, extra[i].alternate!);
      refs.push({ role: "inst_b", slot, childSha256: shaB });
    }
  }
}

async function addProjectComposite(
  c: BundleCollector,
  doc: Record<string, unknown>
): Promise<string> {
  const mainPatch = doc.patch as Patch;
  const refs: ComponentRef[] = [];
  await addProjectInstruments(c, doc, refs);

  const activeBuses = mainPatch.nodes.some((n) => n.t === "summer")
    ? (sends(mainPatch) as SendBus[])
    : [];
  const sendHasFx: Record<SendBus, boolean> = { A: false, B: false, C: false };
  for (const bus of activeBuses) {
    if (!normalSend(mainPatch, bus)) continue;
    const fx = extractSendEffect(mainPatch, bus);
    if (hasEffectModules(fx)) {
      sendHasFx[bus] = true;
      const fxSha = await addFxLeaf(c, fx);
      refs.push({ role: "send_fx", slot: SEND_BUSES.indexOf(bus), childSha256: fxSha });
    }
  }

  if (doc.kit) {
    const kitSha = await addKitComposite(c, doc.kit as Record<string, unknown>);
    refs.push({ role: "kit", slot: 0, childSha256: kitSha });
  }
  const sketchSha = await addSketchComposite(c, doc.sketch as Record<string, unknown>);
  refs.push({ role: "sketch", slot: 0, childSha256: sketchSha });

  const mixerHeader = buildProjectMixerHeader(doc, sendHasFx);
  return c.add("project", encodeProjectComposite(mixerHeader), refs);
}

const DECOMPOSERS: Record<
  ShareDocumentKind,
  (c: BundleCollector, doc: Record<string, unknown>) => Promise<string>
> = {
  patch: (c, doc) => addPatchLeaf(c, doc.patch as Patch),
  fx: (c, doc) => addFxLeaf(c, doc.fx as Patch),
  notes: (c, doc) =>
    addNotesLeaf(
      c,
      doc.bars as number,
      doc.meter as number[],
      doc.notes as Record<string, unknown>
    ),
  drums: (c, doc) =>
    addDrumsLeaf(
      c,
      doc.bars as number,
      doc.meter as number[],
      doc.drums as Record<string, unknown>
    ),
  sketch: (c, doc) => addSketchComposite(c, doc.sketch as Record<string, unknown>),
  kit: (c, doc) => addKitComposite(c, doc.kit as Record<string, unknown>),
  project: addProjectComposite,
};

function assertValidDocHeader(doc: Record<string, unknown>): ShareDocumentKind {
  const valid =
    doc.voltaflora === 1 &&
    typeof doc.kind === "string" &&
    Object.hasOwn(labels, doc.kind) &&
    typeof doc.name === "string" &&
    Boolean(doc.name.trim());
  if (!valid) throw Error("Invalid Voltaflora document");
  return doc.kind as ShareDocumentKind;
}

export async function decomposeDocument(doc: Record<string, unknown>): Promise<ComponentBundle> {
  const kind = assertValidDocHeader(doc);
  assertNoEmbeddedPcm(doc);
  const c = new BundleCollector();
  const rootSha = await DECOMPOSERS[kind](c, doc);
  return c.finish(rootSha, (doc.name as string).trim());
}
