import type { DrumRow, Lane, ModuleNode, Note, Patch } from "../engine/model";
import { decodeKitComposite, decodeSketchComposite } from "./componentPack";
import { decodeProjectComposite } from "./componentProjectPack";
import {
  computeComponentSha256,
  type ComponentBundle,
  type ComponentRecord,
} from "./componentGraph";
import { decodeShareBytes } from "./shareCodec";
import { DOCUMENT_KINDS, MODULE_TYPES, SAMPLE_BANKS } from "./shareRegistry";
import { buildShareRegistrySchema } from "./shareSchema";
import { fromBase64Url, inflateBytes } from "./shareStream";

export interface ComponentStats {
  sha256: string;
  kindCode: number;
  compressedBytes: Uint8Array;
  rawSize: number;
  moduleCodes: number[];
  bankCodes: number[];
  moduleBits: string;
  bankBits: string;
  featureBits: number;
  instrumentCount: number;
  voiceCount: number;
  moduleCount: number;
  wireCount: number;
  modCount: number;
  padCount: number;
  bars: number;
  bpmX100: number;
  meterPacked: number;
  noteCount: number;
}

const SCHEMA = buildShareRegistrySchema();
const MODULE_BY_SLUG = new Map(SCHEMA.modules.map((m) => [m.slug, m]));
const BANK_INDEX = new Map(SAMPLE_BANKS.map((slug, idx) => [slug, idx]));

function toBitString(codes: Iterable<number>, width: number): string {
  const chars = new Array<string>(width).fill("0");
  for (const code of codes) if (code >= 0 && code < width) chars[code] = "1";
  return chars.join("");
}

const packMeter = (meter: number[]) => ((meter[0] & 0xff) << 8) | (meter[1] & 0xff);

function addCreativeSlug(slug: string, modules: Set<number>): number {
  const entry = MODULE_BY_SLUG.get(slug);
  if (entry && !entry.builtin) {
    modules.add(entry.code);
    return 1;
  }
  return 0;
}

function addNodeCodes(node: ModuleNode, modules: Set<number>, banks: Set<number>): number {
  const creative = addCreativeSlug(node.t, modules);
  const sample = node.sample as { bank?: string } | number | undefined;
  if (sample && typeof sample === "object" && typeof sample.bank === "string") {
    const bIdx = BANK_INDEX.get(sample.bank as (typeof SAMPLE_BANKS)[number]);
    if (bIdx !== undefined) banks.add(bIdx);
  }
  return creative;
}

function addGroupNodes(patch: Patch, modules: Set<number>, banks: Set<number>): void {
  const groups = (patch.groups as Array<{ nodes?: ModuleNode[] }> | undefined) ?? [];
  for (const grp of groups) {
    for (const node of grp.nodes ?? []) addNodeCodes(node, modules, banks);
  }
}

function addEffectChains(patch: Patch, modules: Set<number>): void {
  for (const key of ["insert", "fx", "masterFX"] as const) {
    const list = patch[key] as Array<{ t: string }> | undefined;
    if (!Array.isArray(list)) continue;
    for (const item of list) addCreativeSlug(item.t, modules);
  }
}

function lanePairHasEntries(lanes: Lane[][] | undefined): boolean {
  if (!lanes) return false;
  const a = lanes[0] ? lanes[0].length : 0;
  const b = lanes[1] ? lanes[1].length : 0;
  return a + b > 0;
}

function inspectPatchObject(patch: Patch, modules: Set<number>, banks: Set<number>) {
  let creativeCount = 0;
  for (const node of patch.nodes ?? []) creativeCount += addNodeCodes(node, modules, banks);
  addGroupNodes(patch, modules, banks);
  addEffectChains(patch, modules);
  const settings = (patch.settings ?? {}) as { voices?: number; unison?: number };
  return {
    creativeCount,
    wireCount: patch.wires ? patch.wires.length : 0,
    modCount: patch.mods ? patch.mods.length : 0,
    voices: settings.voices ?? 1,
    unison: settings.unison ?? 1,
    hasLanes: lanePairHasEntries(patch.lanes),
  };
}

function countNotesPiece(piece: Record<string, unknown>): number {
  const patterns = piece.patterns as { order: number[]; bank: Record<string, Note[]> } | undefined;
  if (!patterns) return ((piece.notes as Note[] | undefined) ?? []).length;
  let total = 0;
  for (const barNum of patterns.order) {
    total += (patterns.bank[String(barNum)] ?? []).length;
  }
  return total;
}

function addDrumRowInserts(rows: DrumRow[], modules: Set<number>): void {
  for (const row of rows) {
    const chain = row.insert as Array<{ t: string }> | undefined;
    for (const fx of chain ?? []) addCreativeSlug(fx.t, modules);
  }
}

function countSimpleDrumRows(rows: DrumRow[]): { padCount: number; hitCount: number } {
  let hitCount = 0;
  let padCount = 0;
  for (const row of rows) {
    hitCount += row.hits.length;
    if (row.hits.length > 0) padCount++;
  }
  return { padCount, hitCount };
}

function countPatternDrumCells(cells: Array<{ hits: number[] }>, activeLanes: Set<number>): number {
  let hits = 0;
  for (let idx = 0; idx < cells.length; idx++) {
    const n = cells[idx].hits.length;
    hits += n;
    if (n > 0) activeLanes.add(idx);
  }
  return hits;
}

function countDrumsPiece(
  piece: Record<string, unknown>,
  modules: Set<number>
): { padCount: number; hitCount: number } {
  const rows = (piece.drums as DrumRow[] | undefined) ?? [];
  addDrumRowInserts(rows, modules);
  const dp = piece.drumPatterns as
    { order: number[]; bank: Record<string, Array<{ hits: number[] }>> } | undefined;
  if (!dp) return countSimpleDrumRows(rows);

  const activeLanes = new Set<number>();
  for (let idx = 0; idx < rows.length; idx++) {
    if (rows[idx].hits.length > 0) activeLanes.add(idx);
  }
  let hitCount = 0;
  for (const barNum of dp.order) {
    hitCount += countPatternDrumCells(dp.bank[String(barNum)] ?? [], activeLanes);
  }
  return { padCount: activeLanes.size, hitCount };
}

function familyFlagsForModules(modules: Set<number>): number {
  let flags = 0;
  for (const code of modules) {
    const fam = SCHEMA.modules[code]?.family;
    if (fam === "Sequencing" || fam === "Timing & gates") flags |= 8;
    if (fam === "Effects") flags |= 64;
  }
  return flags;
}

function computeDerivedFeatures(
  kindCode: number,
  baseFlags: number,
  modules: Set<number>,
  banks: Set<number>,
  voiceCount: number,
  modCount: number,
  instrumentCount: number
): number {
  let flags = baseFlags | familyFlagsForModules(modules);
  if (voiceCount > 1) flags |= 1;
  if (banks.size > 0) flags |= 4;
  if (modCount > 0) flags |= 16;
  if (kindCode === 6) flags |= 64;
  if (instrumentCount > 1) flags |= 128;
  return flags;
}

function mergeChildSets(
  rec: ComponentRecord,
  bySha: Map<string, ComponentStats>,
  modules: Set<number>,
  banks: Set<number>
): number {
  let childFlags = 0;
  for (const ref of rec.refs) {
    const child = bySha.get(ref.childSha256);
    if (!child) throw Error("Missing child stats for " + ref.childSha256);
    for (const m of child.moduleCodes) modules.add(m);
    for (const b of child.bankCodes) banks.add(b);
    childFlags |= child.featureBits & (1 | 2 | 32 | 64 | 256);
    if (ref.role === "send_fx" || ref.role === "kit_bus") childFlags |= 64;
    if (ref.role === "kit_pad") childFlags |= 256;
  }
  return childFlags;
}

interface RawCounts {
  baseFlags: number;
  instrumentCount: number;
  voiceCount: number;
  moduleCount: number;
  wireCount: number;
  modCount: number;
  padCount: number;
  bars: number;
  bpmX100: number;
  meterPacked: number;
  noteCount: number;
}

const zeroCounts = (): RawCounts => ({
  baseFlags: 0,
  instrumentCount: 0,
  voiceCount: 0,
  moduleCount: 0,
  wireCount: 0,
  modCount: 0,
  padCount: 0,
  bars: 0,
  bpmX100: 0,
  meterPacked: 0,
  noteCount: 0,
});

function inspectLeafCounts(
  rec: ComponentRecord,
  rawBytes: Uint8Array,
  modules: Set<number>,
  banks: Set<number>
): RawCounts {
  const doc = decodeShareBytes(rawBytes);
  const out = zeroCounts();
  if (rec.kind === "patch" || rec.kind === "fx") {
    const p = inspectPatchObject(doc[rec.kind] as Patch, modules, banks);
    out.instrumentCount = rec.kind === "patch" ? 1 : 0;
    out.voiceCount = rec.kind === "patch" ? p.voices : 0;
    out.moduleCount = p.creativeCount;
    out.wireCount = p.wireCount;
    out.modCount = p.modCount;
    if (p.unison > 1) out.baseFlags |= 2;
    if (p.hasLanes) out.baseFlags |= 32;
    return out;
  }
  out.bars = doc.bars as number;
  out.meterPacked = packMeter(doc.meter as number[]);
  if (rec.kind === "notes") {
    out.noteCount = countNotesPiece(doc.notes as Record<string, unknown>);
    return out;
  }
  const d = countDrumsPiece(doc.drums as Record<string, unknown>, modules);
  out.padCount = d.padCount;
  out.noteCount = d.hitCount;
  return out;
}

function inspectSketchCounts(
  rec: ComponentRecord,
  rawBytes: Uint8Array,
  bySha: Map<string, ComponentStats>
): RawCounts {
  const out = zeroCounts();
  const sk = decodeSketchComposite(rawBytes);
  out.bars = sk.bars;
  out.bpmX100 = Math.round(sk.bpm * 100);
  out.meterPacked = packMeter(sk.meter);
  out.instrumentCount = sk.trackNames.length;
  if (sk.loops?.some((l) => l.lanes.length > 0)) out.baseFlags |= 32;
  for (const ref of rec.refs) {
    const ch = bySha.get(ref.childSha256)!;
    out.noteCount += ch.noteCount;
    if (ref.role === "drums_track") out.padCount = ch.padCount;
  }
  return out;
}

function inspectKitCounts(
  rec: ComponentRecord,
  rawBytes: Uint8Array,
  bySha: Map<string, ComponentStats>,
  modules: Set<number>,
  banks: Set<number>
): RawCounts {
  const out = zeroCounts();
  const kit = decodeKitComposite(rawBytes);
  for (const pad of kit.pads) {
    if (pad.storage.mode !== 0) out.padCount++;
    if (pad.storage.mode === 1) {
      out.moduleCount += addNodeCodes(pad.storage.node, modules, banks);
    }
  }
  for (const ref of rec.refs) {
    const ch = bySha.get(ref.childSha256)!;
    out.moduleCount += ch.moduleCount;
    out.wireCount += ch.wireCount;
    out.modCount += ch.modCount;
  }
  return out;
}

const GRAPH_REF_ROLES = new Set(["inst_a", "inst_b", "send_fx", "kit"]);

function addProjectRefCounts(
  out: RawCounts,
  role: string,
  ch: ComponentStats,
  pads: { kit: number | null; sketch: number }
): void {
  if (role === "inst_a") out.voiceCount += ch.voiceCount;
  if (GRAPH_REF_ROLES.has(role)) {
    out.moduleCount += ch.moduleCount;
    out.wireCount += ch.wireCount;
    out.modCount += ch.modCount;
  }
  if (role === "kit") pads.kit = ch.padCount;
  if (role === "sketch") {
    out.bars = ch.bars;
    out.bpmX100 = ch.bpmX100;
    out.meterPacked = ch.meterPacked;
    out.noteCount = ch.noteCount;
    pads.sketch = ch.padCount;
  }
}

function inspectProjectCounts(
  rec: ComponentRecord,
  rawBytes: Uint8Array,
  bySha: Map<string, ComponentStats>,
  modules: Set<number>,
  banks: Set<number>
): RawCounts {
  const out = zeroCounts();
  const proj = decodeProjectComposite(rawBytes);
  out.instrumentCount = proj.slots.length;
  if (lanePairHasEntries(proj.consoleLanes)) out.baseFlags |= 32;
  if (proj.customConsole) {
    const cc = inspectPatchObject(proj.customConsole, modules, banks);
    out.moduleCount += cc.creativeCount;
    if (cc.hasLanes) out.baseFlags |= 32;
  }
  const pads: { kit: number | null; sketch: number } = { kit: null, sketch: 0 };
  for (const ref of rec.refs) {
    addProjectRefCounts(out, ref.role, bySha.get(ref.childSha256)!, pads);
  }
  out.padCount = pads.kit ?? pads.sketch;
  return out;
}

function inspectCompositeCounts(
  rec: ComponentRecord,
  rawBytes: Uint8Array,
  bySha: Map<string, ComponentStats>,
  modules: Set<number>,
  banks: Set<number>
): RawCounts {
  if (rec.kind === "sketch") return inspectSketchCounts(rec, rawBytes, bySha);
  if (rec.kind === "kit") return inspectKitCounts(rec, rawBytes, bySha, modules, banks);
  return inspectProjectCounts(rec, rawBytes, bySha, modules, banks);
}

export async function inspectBundleStats(
  bundle: ComponentBundle
): Promise<Map<string, ComponentStats>> {
  if (MODULE_TYPES.length > 128 || SAMPLE_BANKS.length > 64)
    throw Error("Registry exceeds SQL bitfield width");
  const bySha = new Map<string, ComponentStats>();
  for (const rec of bundle.components) {
    const compressedBytes = fromBase64Url(rec.ownBytesB64);
    const rawBytes = await inflateBytes(compressedBytes);
    if (rawBytes.byteLength !== rec.rawSize)
      throw Error("Component rawSize mismatch for " + rec.sha256);
    if ((await computeComponentSha256(rec.kind, rawBytes, rec.refs)) !== rec.sha256) {
      throw Error("Component SHA-256 mismatch for " + rec.sha256);
    }
    const kindCode = DOCUMENT_KINDS.indexOf(rec.kind);
    const modules = new Set<number>();
    const banks = new Set<number>();
    const childFlags = mergeChildSets(rec, bySha, modules, banks);
    const isComp = rec.kind === "project" || rec.kind === "kit" || rec.kind === "sketch";
    const c = isComp
      ? inspectCompositeCounts(rec, rawBytes, bySha, modules, banks)
      : inspectLeafCounts(rec, rawBytes, modules, banks);
    const featureBits = computeDerivedFeatures(
      kindCode,
      c.baseFlags | childFlags,
      modules,
      banks,
      c.voiceCount,
      c.modCount,
      c.instrumentCount
    );
    const moduleCodes = [...modules].sort((a, b) => a - b);
    const bankCodes = [...banks].sort((a, b) => a - b);
    bySha.set(rec.sha256, {
      sha256: rec.sha256,
      kindCode,
      compressedBytes,
      rawSize: rawBytes.byteLength,
      moduleCodes,
      bankCodes,
      moduleBits: toBitString(moduleCodes, 128),
      bankBits: toBitString(bankCodes, 64),
      featureBits,
      instrumentCount: c.instrumentCount,
      voiceCount: c.voiceCount,
      moduleCount: c.moduleCount,
      wireCount: c.wireCount,
      modCount: c.modCount,
      padCount: c.padCount,
      bars: c.bars,
      bpmX100: c.bpmX100,
      meterPacked: c.meterPacked,
      noteCount: c.noteCount,
    });
  }
  return bySha;
}
