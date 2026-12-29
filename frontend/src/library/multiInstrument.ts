import { cloneData } from "../engine/clone";
import type { Lane, Mapping, Patch, Session, Wire } from "../engine/model";
import { heldInstrumentIndex, heldPrefix, isHeldPrefix } from "../engine/laneSignals";
import { faderPosition } from "../engine/values";
import { owner } from "../engine/voices";
import { drumNumber } from "../sequencing/drumPatterns";
import { expand, numberAt, resizeSong } from "../sequencing/patterns";
import {
  yieldMixerNames,
  CONSOLE_TYPES,
  defaultInstrumentPatch,
  expectedSources,
  extractInstrument,
  findTypeNode,
  FIXED_TYPES,
  instrumentAt,
  instrumentChannelKey,
  instrumentCount,
  instrumentTracks,
  isConsoleNode,
  MAX_INSTRUMENTS,
  normalizePureInstrument,
  replaceInstrument,
  syncConsoleChannels,
  verifyConsoleStructure,
  verifyExtraLayers,
} from "./instrumentRack";

export {
  CONSOLE_TYPES,
  defaultInstrumentPatch,
  expectedSources,
  extractInstrument,
  findTypeNode,
  FIXED_TYPES,
  instrumentAt,
  instrumentChannelKey,
  instrumentCount,
  instrumentTracks,
  isConsoleNode,
  MAX_INSTRUMENTS,
  normalizePureInstrument,
  replaceInstrument,
  syncConsoleChannels,
  verifyConsoleStructure,
  verifyExtraLayers,
};

export interface VariationSlot {
  bank: string;
  alternate: Patch | null;
}

/** Instruments are identified by position: "main", "track2", "track3", "track4". */
export function trackName(index: number): string {
  return index === 0 ? "main" : "track" + (index + 1);
}

function createEmptyTrackFromPatch(g: Session, patch: Patch, index: number): Session {
  const bars = g.bars || 1;
  return {
    ...cloneData(patch),
    track: trackName(index),
    bpm: g.bpm,
    volume: g.volume,
    bars,
    meter: cloneData(g.meter),
    clip: true,
    notes: [[], cloneData(g.notes[1] ?? [])],
    patterns: { order: Array.from({ length: bars }, () => 0), bank: {} },
    layers: [],
    drums: [],
  };
}

export function addInstrument(g: Session, customPatch?: Patch): number {
  g.layers ??= [];
  if (instrumentCount(g) >= MAX_INSTRUMENTS) {
    throw Error("Maximum of four instruments reached.");
  }
  const slotNumber = instrumentCount(g) + 1;
  const patch = customPatch
    ? normalizePureInstrument(customPatch)
    : defaultInstrumentPatch("Instrument " + slotNumber);
  yieldMixerNames(g, patch);
  g.layers.push(createEmptyTrackFromPatch(g, patch, slotNumber - 1));
  syncConsoleChannels(g);
  return g.layers.length;
}

function copyStripSettings(g: Session, fromIdx: number, toIdx: number): void {
  const stripNode = findTypeNode(g, "strips");
  if (!stripNode) return;
  const fromKey = instrumentChannelKey(fromIdx);
  const toKey = instrumentChannelKey(toIdx);
  stripNode.p[toKey + "Vol"] = stripNode.p[fromKey + "Vol"] ?? faderPosition(0.86);
  stripNode.p[toKey + "Pan"] = stripNode.p[fromKey + "Pan"] ?? 0.5;
  for (const bus of (stripNode.channels as string[]) ?? []) {
    stripNode.p[toKey + "Send" + bus] = stripNode.p[fromKey + "Send" + bus] ?? 0;
  }
}

export function getVariationSlot(
  g: Session,
  index: number,
  rootSlot: VariationSlot
): VariationSlot {
  if (index <= 0) return { bank: rootSlot.bank, alternate: rootSlot.alternate };
  const layer = g.layers[index - 1];
  return {
    bank: (layer?.compareBank as string | undefined) ?? "A",
    alternate: (layer?.comparison as Patch | null | undefined) ?? null,
  };
}

export function setVariationSlot(
  g: Session,
  index: number,
  next: VariationSlot,
  rootSlot: VariationSlot
): void {
  const cleanAlt = next.alternate ? normalizePureInstrument(next.alternate) : null;
  if (index <= 0) {
    rootSlot.bank = next.bank;
    rootSlot.alternate = cleanAlt;
    return;
  }
  const layer = g.layers[index - 1];
  if (!layer) return;
  layer.compareBank = next.bank;
  layer.comparison = cleanAlt;
}

export function duplicateInstrument(
  g: Session,
  sourceIdx: number,
  rootSlot?: VariationSlot
): number {
  const basePatch = extractInstrument(g, sourceIdx);
  const baseName = basePatch.name || "Instrument " + (sourceIdx + 1);
  basePatch.name = baseName + " copy";
  basePatch.label = basePatch.name;
  const newIdx = addInstrument(g, basePatch);
  const srcTrack = instrumentAt(g, sourceIdx);
  const dstTrack = instrumentAt(g, newIdx);
  if (srcTrack.key) dstTrack.key = cloneData(srcTrack.key);
  if (srcTrack.gen) dstTrack.gen = cloneData(srcTrack.gen);
  dstTrack.clip = srcTrack.clip;
  copyStripSettings(g, sourceIdx, newIdx);
  if (rootSlot) {
    const slot = getVariationSlot(g, sourceIdx, rootSlot);
    setVariationSlot(g, newIdx, cloneData(slot), rootSlot);
  }
  return newIdx;
}

function remapHeldPort(port: string, removedIdx: number): string | null {
  if (!port) return port;
  const prefix = owner(port);
  if (!isHeldPrefix(prefix)) return port;
  const idx = heldInstrumentIndex(prefix);
  if (idx === removedIdx) return null;
  if (idx > removedIdx) return heldPrefix(idx - 1) + port.slice(prefix.length);
  return port;
}

function remapHeldInGenerators(patch: Patch, removedIdx: number): void {
  for (const gen of [patch.generator, ...(patch.generators ?? [])]) {
    if (!gen) continue;
    for (const [k, v] of Object.entries(gen)) {
      if (typeof v !== "string") continue;
      const next = remapHeldPort(v, removedIdx);
      if (next === null) delete gen[k];
      else gen[k] = next;
    }
  }
}

function remapHeldInPatch(patch: Patch, removedIdx: number): void {
  patch.wires = patch.wires
    .map(([a, b]): Wire | null => {
      const nextA = remapHeldPort(a, removedIdx);
      return nextA ? [nextA, b] : null;
    })
    .filter((w): w is Wire => w !== null);
  patch.mods = patch.mods
    .map((m): Mapping | null => {
      const nextSrc = remapHeldPort(m.src, removedIdx);
      if (!nextSrc) return null;
      const nextVia = m.via ? (remapHeldPort(m.via, removedIdx) ?? "") : m.via;
      return nextVia === m.via && nextSrc === m.src ? m : { ...m, src: nextSrc, via: nextVia };
    })
    .filter((m): m is Mapping => m !== null);
  remapHeldInGenerators(patch, removedIdx);
  for (const sub of (patch.groups as Patch[]) ?? []) remapHeldInPatch(sub, removedIdx);
}

function remapStripSocket(port: string, removedIdx: number): string | null {
  if (!port.startsWith("strips.")) return port;
  const match = /^(Main|Inst[2-4])(Vol|Pan|Send[ABC]|Dry|[ABC])$/.exec(port.slice(7));
  if (!match) return port;
  const idx = match[1] === "Main" ? 0 : Number(match[1].slice(4)) - 1;
  if (idx === removedIdx) return null;
  if (idx > removedIdx) return "strips." + instrumentChannelKey(idx - 1) + match[2];
  return port;
}

function remapConsoleRoutes(g: Session, removedIdx: number): void {
  remapHeldInPatch(g, removedIdx);
  g.mods = g.mods
    .map((m): Mapping | null => {
      const src = remapStripSocket(m.src, removedIdx);
      const dst = remapStripSocket(m.dest, removedIdx);
      if (!src || !dst) return null;
      const via = m.via ? (remapStripSocket(m.via, removedIdx) ?? "") : m.via;
      return { ...m, src, dest: dst, via };
    })
    .filter((m): m is Mapping => m !== null);
  const loopLanes = (g.loops ?? []).map((l: { lanes: Lane[] }) => l.lanes);
  for (const list of [g.lanes[0], g.lanes[1], ...loopLanes]) {
    for (let i = list.length - 1; i >= 0; i--) {
      const next = remapStripSocket(list[i].dest, removedIdx);
      if (!next) list.splice(i, 1);
      else list[i].dest = next;
    }
  }
}

interface SurvivorSnapshot {
  trackId: string;
  patch: Patch;
  variation: VariationSlot;
  stripValues: Record<string, number>;
  notesName?: string;
  key?: Session["key"];
  patterns?: Session["patterns"];
  notes0: Session["notes"][number];
  clip: boolean;
  gen?: Session["gen"];
  offset?: number;
  repeats?: number;
  muted?: boolean;
  solo?: boolean;
}

function readStripSnapshot(g: Session, idx: number): Record<string, number> {
  const stripNode = findTypeNode(g, "strips");
  if (!stripNode) return {};
  const key = instrumentChannelKey(idx);
  const snap: Record<string, number> = {
    Vol: stripNode.p[key + "Vol"] ?? faderPosition(0.86),
    Pan: stripNode.p[key + "Pan"] ?? 0.5,
  };
  for (const bus of (stripNode.channels as string[]) ?? []) {
    snap["Send" + bus] = stripNode.p[key + "Send" + bus] ?? 0;
  }
  return snap;
}

function writeStripSnapshot(g: Session, idx: number, snap: Record<string, number>): void {
  const stripNode = findTypeNode(g, "strips");
  if (!stripNode) return;
  const key = instrumentChannelKey(idx);
  for (const [suffix, val] of Object.entries(snap)) {
    if (Object.hasOwn(stripNode.p, key + suffix)) stripNode.p[key + suffix] = val;
  }
}

function setOptional<K extends keyof Session>(target: Session, key: K, value: Session[K]): void {
  if (value !== undefined) target[key] = value;
  else delete target[key];
}

function applyMusicSnapshot(
  target: Session,
  snap: SurvivorSnapshot,
  scratch: Session["notes"][number]
): void {
  setOptional(target, "notesName", snap.notesName);
  setOptional(target, "key", snap.key);
  setOptional(target, "patterns", snap.patterns);
  target.notes = [snap.notes0, cloneData(scratch)];
  target.clip = snap.clip;
  setOptional(target, "gen", snap.gen);
  setOptional(target, "offset", snap.offset);
  setOptional(target, "repeats", snap.repeats);
  setOptional(target, "muted", snap.muted);
  setOptional(target, "solo", snap.solo);
  if (target.patterns) expand(target);
}

function trimTrailingEmptyBars(g: Session): void {
  if (!g.patterns && !g.drumPatterns && !g.layers.length) return;
  const tracks = instrumentTracks(g);
  let end = g.bars;
  while (
    end > 1 &&
    !drumNumber(g, end - 1) &&
    tracks.every((tr) => !numberAt({ ...tr, bars: g.bars, meter: g.meter } as Session, end - 1))
  ) {
    end--;
  }
  if (end < g.bars) resizeSong(g, end);
}

function collectSurvivors(
  g: Session,
  removeIdx: number,
  rootSlot: VariationSlot
): SurvivorSnapshot[] {
  const total = instrumentCount(g);
  const survivors: SurvivorSnapshot[] = [];
  for (let i = 0; i < total; i++) {
    if (i === removeIdx) continue;
    const tr = instrumentAt(g, i);
    const patch = extractInstrument(g, i);
    remapHeldInPatch(patch, removeIdx);
    const variation = cloneData(getVariationSlot(g, i, rootSlot));
    if (variation.alternate) remapHeldInPatch(variation.alternate, removeIdx);
    survivors.push({
      trackId: tr.track,
      patch,
      variation,
      stripValues: readStripSnapshot(g, i),
      notesName: tr.notesName,
      key: cloneData(tr.key),
      patterns: cloneData(tr.patterns),
      notes0: cloneData(tr.notes[0] ?? []),
      clip: tr.clip,
      gen: cloneData(tr.gen),
      offset: tr.offset,
      repeats: tr.repeats,
      muted: tr.muted,
      solo: tr.solo,
    });
  }
  return survivors;
}

function remapDrumTargets(g: Session, survivors: SurvivorSnapshot[]): void {
  for (const d of g.drums) {
    if (!d.target) continue;
    const index = survivors.findIndex((snap) => snap.trackId === d.target);
    if (index < 0) delete d.target;
    else d.target = trackName(index);
  }
}

export function removeInstrument(
  g: Session,
  removeIdx: number,
  rootSlot: VariationSlot = { bank: "A", alternate: null }
): number {
  const total = instrumentCount(g);
  if (total <= 1 || removeIdx < 0 || removeIdx >= total) {
    throw Error("At least one instrument must remain.");
  }
  const survivors = collectSurvivors(g, removeIdx, rootSlot);

  remapConsoleRoutes(g, removeIdx);
  if (g.kit) {
    remapHeldInPatch(g.kit.bus, removeIdx);
    for (const pad of g.kit.pads) remapHeldInPatch(pad.patch, removeIdx);
  }

  const scratch = cloneData(g.notes[1] ?? []);
  replaceInstrument(g, 0, survivors[0].patch);
  applyMusicSnapshot(g, survivors[0], scratch);
  rootSlot.bank = survivors[0].variation.bank;
  rootSlot.alternate = survivors[0].variation.alternate;

  g.layers = survivors.slice(1).map((snap, i) => {
    const layer = createEmptyTrackFromPatch(g, snap.patch, i + 1);
    applyMusicSnapshot(layer, snap, scratch);
    layer.compareBank = snap.variation.bank;
    layer.comparison = snap.variation.alternate;
    return layer;
  });

  remapDrumTargets(g, survivors);
  syncConsoleChannels(g);
  survivors.forEach((snap, idx) => writeStripSnapshot(g, idx, snap.stripValues));
  trimTrailingEmptyBars(g);
  return Math.min(removeIdx, survivors.length - 1);
}
