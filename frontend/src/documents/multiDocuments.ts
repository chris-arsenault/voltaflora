import type { Patch, Session } from "../engine/model";
import { yieldMixerNames } from "../library/instrumentRack";
import {
  addInstrument,
  expectedSources,
  findTypeNode,
  instrumentAt,
  instrumentCount,
  MAX_INSTRUMENTS,
  normalizePureInstrument,
  replaceInstrument,
  syncConsoleChannels,
} from "../library/multiInstrument";
import { validate } from "../modules/modules";
import { resizeSong } from "../sequencing/patterns";
import { migrateSources } from "./migration";

export interface ExtraInstrumentEntry {
  patch: Patch;
  bank?: string;
  alternate?: Patch;
}

export function serializeExtraInstruments(
  layers: Session[],
  pieceFn: (g: Patch, kind: string) => Record<string, unknown>
): Array<Record<string, unknown>> {
  return layers.map((layer) => {
    const entry: Record<string, unknown> = { patch: pieceFn(layer, "patch") };
    if (layer.compareBank === "B") entry.bank = "B";
    if (layer.comparison) entry.alternate = pieceFn(layer.comparison, "patch");
    return entry;
  });
}

export function syncExtraSketchTracks(
  g: Session,
  extraTracks: unknown[] | undefined,
  applyNotesFn: (track: Session, n: unknown) => void
): void {
  const list = Array.isArray(extraTracks) ? extraTracks : [];
  if (list.length > MAX_INSTRUMENTS - 1) {
    throw Error("A sequence supports up to four instruments.");
  }
  g.layers ??= [];
  while (g.layers.length < list.length) addInstrument(g);
  for (let i = 0; i < g.layers.length; i++) {
    const layer = g.layers[i];
    layer.bars = g.bars;
    layer.meter = structuredClone(g.meter);
    layer.bpm = g.bpm;
    layer.notes[1] = structuredClone(g.notes[1]);
    if (i < list.length) {
      applyNotesFn(layer, list[i]);
    } else {
      delete layer.key;
      layer.patterns = { order: Array.from({ length: g.bars }, () => 0), bank: {} };
      layer.notes[0] = [];
      layer.clip = true;
    }
  }
  syncConsoleChannels(g);
}

export function validatePureAlternate(altRaw: Patch): Patch {
  const copy = structuredClone(altRaw);
  migrateSources(copy);
  const clean = normalizePureInstrument(copy);
  validate(clean);
  return clean;
}

export function isPureInstoutPatch(patch: Patch | undefined): boolean {
  return Boolean(Array.isArray(patch?.nodes) && patch.nodes.some((n) => n.t === "instout"));
}

function appendProjectInstrument(g: Session, item: ExtraInstrumentEntry): void {
  if (!item?.patch || (item.bank !== undefined && !["A", "B"].includes(item.bank))) {
    throw Error("Invalid instrument entry");
  }
  const incoming = structuredClone(item.patch);
  migrateSources(incoming);
  const idx = addInstrument(g, incoming);
  const layer = g.layers[idx - 1];
  if (incoming.muted !== undefined) layer.muted = Boolean(incoming.muted);
  if (incoming.solo !== undefined) layer.solo = Boolean(incoming.solo);
  layer.compareBank = item.bank === "B" ? "B" : "A";
  if (item.alternate) layer.comparison = validatePureAlternate(item.alternate);
}

export function applyProjectInstruments(
  g: Session,
  entries: ExtraInstrumentEntry[] | undefined
): void {
  if (!entries) return;
  if (!Array.isArray(entries) || entries.length > MAX_INSTRUMENTS - 1) {
    throw Error("A project supports up to four instruments.");
  }
  // Clashing names must change before the mixer is copied, or the copy keeps the old ones.
  const nodes = entries.flatMap((item) => item?.patch?.nodes ?? []);
  yieldMixerNames(g, { nodes } as unknown as Patch);
  const savedStrips = structuredClone(findTypeNode(g, "strips"));
  const savedSummer = structuredClone(findTypeNode(g, "summer"));
  const savedSendIns = new Map(
    g.nodes.filter((n) => n.t === "sendin").map((n) => [n.id, structuredClone(n)])
  );
  const savedWires = structuredClone(g.wires);
  for (const item of entries) appendProjectInstrument(g, item);
  const expected = expectedSources(instrumentCount(g));
  if (savedStrips && JSON.stringify(savedStrips.sources) === JSON.stringify(expected)) {
    Object.assign(findTypeNode(g, "strips")!, savedStrips);
    if (savedSummer) Object.assign(findTypeNode(g, "summer")!, savedSummer);
    for (const [id, snap] of savedSendIns) {
      const found = g.nodes.find((n) => n.id === id);
      if (found) Object.assign(found, snap);
    }
    g.wires = savedWires;
  }
}

export function shouldReplacePureSlot(
  g: Session,
  patch: Patch | undefined,
  instrumentIndex: number | null
): boolean {
  return instrumentIndex !== null || (g.layers?.length ?? 0) > 0 || isPureInstoutPatch(patch);
}

function assertValidSlot(g: Session, slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= instrumentCount(g)) {
    throw Error("The selected instrument is unavailable.");
  }
}

function assertCompletePatch(p: Partial<Patch> | undefined): asserts p is Patch {
  const keys = ["nodes", "wires", "mods", "settings", "lanes"] as const;
  if (!p || keys.some((k) => !p[k])) throw Error("Incomplete instrument patch");
}

export function applyPureSlotDocument(
  g: Session,
  d: { name: string; patch?: Partial<Patch> },
  bank: string,
  alternate: Patch | null,
  instrumentIndex: number | null,
  preflightFn: (session: Session) => void
): {
  g: Session;
  bank: string;
  alternate: Patch | null;
  padIndex?: number;
  instrumentIndex?: number;
} {
  const slot = instrumentIndex ?? 0;
  assertValidSlot(g, slot);
  assertCompletePatch(d.patch);
  const incoming = { ...d.patch, name: d.name };
  migrateSources(incoming);
  replaceInstrument(g, slot, incoming);
  preflightFn(g);
  return instrumentIndex !== null
    ? { g, bank, alternate, instrumentIndex: slot }
    : { g, bank, alternate };
}

function assertPatternOrder(order: unknown, minLen: number, message: string): void {
  if (!Array.isArray(order) || order.length < minLen) throw Error(message);
}

function assertRowPatternOrders(g: Session, kind: string, docBars: number, slot: number): void {
  const tracks = [g, ...(g.layers ?? [])];
  for (let idx = 0; idx < tracks.length; idx++) {
    const tr = tracks[idx];
    const minLen = kind === "notes" && idx === slot ? docBars : g.bars;
    if (tr.patterns) assertPatternOrder(tr.patterns.order, minLen, "Invalid instrument order");
  }
  const minDrumLen = kind === "drums" ? docBars : g.bars;
  if (g.drumPatterns) assertPatternOrder(g.drumPatterns.order, minDrumLen, "Invalid drum order");
}

export function applyRowDocument(
  g: Session,
  d: Record<string, unknown>,
  slot: number,
  applyNotesFn: (track: Session, n: unknown) => void,
  replaceDrumsFn: (g: Session, drums: unknown) => void
): void {
  const docBars = d.bars as number;
  if (!Number.isInteger(docBars) || docBars < 1 || docBars > 16) throw Error("Invalid bar count");
  const bars = Math.max(docBars, g.bars);
  if (d.kind === "notes") {
    if (!Number.isInteger(slot) || slot < 0 || slot >= instrumentCount(g)) {
      throw Error("The selected instrument is unavailable.");
    }
    const targetTrack = instrumentAt(g, slot);
    applyNotesFn(targetTrack, d.notes);
    targetTrack.notesName = d.name as string;
  } else {
    replaceDrumsFn(g, d.drums);
    g.drumsName = d.name as string;
  }
  assertRowPatternOrders(g, d.kind as string, docBars, slot);
  resizeSong(g, bars);
}
