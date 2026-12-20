import { drumNumber, rowSpan } from "../sequencing/drumPatterns";
import { drumEvents } from "../sequencing/music";
import { drumSample } from "../sequencing/rhythm";
import type { ManagedPart } from "./dsp/partStep";
import { attachLane, publishHit, type signalBank } from "./laneSignals";
import type { DrumRow, Patch, Session, Signal } from "./model";
import type { SessionPrograms } from "./programs";
import { stereo } from "./returns";

export {
  captureGlobalPadFrame,
  fastForwardSleepingPad,
  tryFastForwardHitFreeKitBlock,
} from "./kitFastForward";

export interface ScheduledDrumHit {
  start: number;
  tick: number;
  chance: number;
  vel: number;
  sound: number;
  pitch: number;
  repeat?: number;
  index?: number;
  shift?: number;
  sample?: unknown;
}

export interface KitRowSlot {
  event: {
    source: string;
    id: number;
    duration: number;
    sample?: unknown;
    pitch?: number;
    velocity?: number;
  };
  age: number;
  vol: number;
  bank: Record<number, ScheduledDrumHit[]>;
  events?: ScheduledDrumHit[];
  number: number;
  next: number;
  prev: number;
  key: string;
  row: DrumRow;
  silent: boolean;
  span: number;
  fx: Array<(x: number) => number> & { signature?: string };
  signals: Record<string, Signal>;
  part: ManagedPart | null;
  choke?: number;
  choked?: boolean;
  left?: number;
  right?: number;
  fired?: boolean;
  hit?: ScheduledDrumHit;
  sound?: number;
  strikes?: number;
  lastStrike?: number;
}

interface PatternSeqLike {
  hits: DrumRow["hits"];
  steps?: DrumRow["steps"];
}

function createEmptyKitRowSlot(i: number, row: DrumRow): KitRowSlot {
  return {
    event: { source: "pad", id: i * 1e9, duration: 1 },
    age: 9,
    vol: 0,
    bank: { 0: [] },
    number: -1,
    next: 0,
    prev: Infinity,
    key: "",
    row,
    silent: false,
    span: 16,
    fx: [],
    signals: {},
    part: null,
  };
}

function rebuildDrumRowBank(d: KitRowSlot, row: DrumRow, g: Session, key: string, i: number): void {
  const patterns: Array<[string | number, PatternSeqLike]> = g.drumPatterns
    ? Object.entries(g.drumPatterns.bank as Record<string, PatternSeqLike[]>).map(([n, lanes]) => [
        n,
        lanes[i],
      ])
    : [[1, { hits: row.hits, steps: row.steps }]];
  d.bank = { 0: [] };
  for (const [n, seq] of patterns) {
    d.bank[Number(n)] = drumEvents(
      { ...row, hits: seq.hits, steps: seq.steps },
      g,
      row.bars || 1,
      true
    ) as ScheduledDrumHit[];
  }
  d.number = -1;
  d.next = 0;
  d.prev = Infinity;
  d.key = key;
}

export function buildKitRows(
  g: Session,
  sr: number,
  length: number,
  bank: ReturnType<typeof signalBank>,
  prevKit: KitRowSlot[] | undefined,
  buildLocalPart: (
    patch: Patch,
    prev: ManagedPart | null | undefined,
    place: string,
    pads: KitRowSlot[]
  ) => ManagedPart,
  programs: SessionPrograms
): KitRowSlot[] {
  const prevLen = prevKit?.length ?? 0;
  for (let i = g.drums.length; i < prevLen; i++) {
    for (const cell of Object.values(prevKit![i].signals)) cell.v = 0;
  }
  const solo = g.drums.some((r) => Boolean(r.solo));
  return g.drums.map((row: DrumRow, i: number) => {
    const patKey = g.drumPatterns ? g.drumPatterns.bank : [row.hits, row.steps];
    const key = JSON.stringify([
      row.division,
      row.span,
      row.bars,
      row.pitch,
      row.sound,
      length,
      i,
      patKey,
    ]);
    const d = prevKit?.[i] ?? createEmptyKitRowSlot(i, row);
    d.event.duration = Math.round((0.45 * sr * 15) / g.bpm);
    if (key !== d.key) rebuildDrumRowBank(d, row, g, key, i);
    d.row = row;
    d.silent = Boolean(row.muted || (solo && !row.solo));
    d.span = rowSpan(row, length);
    d.fx = stereo(row.insert, sr, programs[`insert${i}`], d.fx);
    const pad = g.kit?.pads[i];
    d.signals = attachLane(bank, i);
    d.part = pad ? buildLocalPart(pad.patch, d.part, `pad${i}`, [d]) : null;
    if (pad) {
      d.event.duration = Math.max(1, Math.round((pad.gate * sr) / 1000));
      d.choke = pad.choke;
      d.left = pad.level * Math.sqrt(1 - pad.pan);
      d.right = pad.level * Math.sqrt(1 + pad.pan);
    }
    return d;
  });
}

function hitPassesChance(
  row: DrumRow,
  j: number,
  hit: ScheduledDrumHit,
  absBarTime: number,
  length: number
): boolean {
  if (hit.chance >= 100) return true;
  const cycle = Math.floor(absBarTime / (row.span || length * (row.bars || 1)));
  let seed =
    Math.imul(cycle + 1, 2654435761) ^ Math.imul(hit.tick + 1, 2246822519) ^ (row.seed ?? j);
  seed = Math.imul(seed ^ (seed >>> 16), 3266489917);
  return (seed >>> 0) / 4294967296 < hit.chance / 100;
}

function seekWrappedEventIndex(events: readonly ScheduledDrumHit[], time: number): number {
  let idx = 0;
  while (idx < events.length && events[idx].start < time - 0.001) idx++;
  return idx;
}

function resolveRowEvents(d: KitRowSlot, pattern: number): readonly ScheduledDrumHit[] {
  return pattern !== d.number ? d.bank[pattern] || d.bank[0] : d.events || d.bank[0];
}

function rowWouldFireAt(
  d: KitRowSlot,
  j: number,
  pattern: number,
  absBarTime: number,
  length: number
): boolean {
  const events = resolveRowEvents(d, pattern);
  const time = absBarTime % d.span;
  const wrapped = pattern !== d.number || time < d.prev;
  let idx = wrapped ? seekWrappedEventIndex(events, time) : d.next;
  while (idx < events.length && events[idx].start <= time + 0.000001) {
    if (hitPassesChance(d.row, j, events[idx], absBarTime, length)) return true;
    idx++;
  }
  return false;
}

export function hasActiveChokePads(kit: readonly KitRowSlot[]): boolean {
  for (let j = 0; j < kit.length; j++) {
    const d = kit[j];
    if (d.part && !d.silent && (d.choke || d.choked)) return true;
  }
  return false;
}

export function wouldChokePadFire(
  kit: readonly KitRowSlot[],
  g: Session,
  bar: number,
  t: number,
  length: number,
  patternOverride?: number
): boolean {
  const pattern = patternOverride ?? drumNumber(g, bar % g.bars);
  const absBarTime = bar * length + t;
  for (let j = 0; j < kit.length; j++) {
    const d = kit[j];
    if (!d.part || d.silent || (!d.choke && !d.choked)) continue;
    if (rowWouldFireAt(d, j, pattern, absBarTime, length)) return true;
  }
  return false;
}

function applyChokeGroup(kit: KitRowSlot[], source: KitRowSlot): void {
  source.choked = false;
  if (!source.choke) return;
  for (const other of kit) {
    if (other === source || other.choke !== source.choke || !other.part) continue;
    other.choked = true;
    for (const voice of other.part.stacks) {
      for (const state of voice.sampleStates as Array<{ playing: boolean }>) {
        state.playing = false;
      }
    }
  }
}

function applyRowHit(d: KitRowSlot, hit: ScheduledDrumHit, mainFrame: number): void {
  if (!d.silent) {
    d.strikes = (d.strikes || 0) + 1;
    d.lastStrike = mainFrame;
  }
  d.event.sample = hit.sample;
  d.hit = hit;
  d.age = 0;
  d.vol = hit.vel;
  d.sound = hit.sound;
  d.fired = true;
  d.event.pitch = hit.pitch;
  d.event.velocity = hit.vel;
  d.event.id++;
}

function triggerDueHitsOnRow(
  d: KitRowSlot,
  j: number,
  pattern: number,
  absBarTime: number,
  length: number,
  mainFrame: number
): void {
  const time = absBarTime % d.span;
  if (pattern !== d.number) {
    d.number = pattern;
    d.events = d.bank[pattern] || d.bank[0];
    d.prev = Infinity;
  }
  const evs = d.events!;
  d.fired = false;
  if (time < d.prev) d.next = seekWrappedEventIndex(evs, time);
  d.prev = time;
  while (d.next < evs.length && evs[d.next].start <= time + 0.000001) {
    const hit = evs[d.next++];
    if (hitPassesChance(d.row, j, hit, absBarTime, length)) applyRowHit(d, hit, mainFrame);
  }
}

function shouldRenderLegacyDrumSample(d: KitRowSlot): boolean {
  if (d.part || d.silent || d.row.target) return false;
  return d.age < 0.75 || Boolean(d.row.insert?.length);
}

function recordRowFiredBit(kit: KitRowSlot[], d: KitRowSlot, j: number): number {
  if (!d.fired || d.silent) return 0;
  if (d.part) applyChokeGroup(kit, d);
  return j < 32 ? (1 << j) >>> 0 : 0;
}

export interface KitFrameStepResult {
  legacyL: number;
  legacyR: number;
  firedBits: number;
}

export function stepKitFrame(
  kit: KitRowSlot[],
  g: Session,
  sr: number,
  bar: number,
  t: number,
  length: number,
  dr: number[],
  mainFrame: number,
  out?: KitFrameStepResult,
  patternOverride?: number
): KitFrameStepResult {
  const pattern = patternOverride ?? drumNumber(g, bar % g.bars);
  const absBarTime = bar * length + t;
  const invSr = 1 / sr;
  let legacyL = 0;
  let legacyR = 0;
  let firedBits = 0;

  for (let j = 0; j < kit.length; j++) {
    const d = kit[j];
    triggerDueHitsOnRow(d, j, pattern, absBarTime, length, mainFrame);
    if (j < 3) dr[j] = d.silent ? 9 : d.age;
    publishHit(d, sr);
    firedBits |= recordRowFiredBit(kit, d, j);
    if (shouldRenderLegacyDrumSample(d)) {
      const x = (drumSample(d.sound ?? 7, d.age) ?? 0) * d.vol * (d.row.level ?? 1);
      legacyL += d.fx[0](x);
      legacyR += d.fx[1](x);
    }
    d.age += invSr;
  }
  if (out) {
    out.legacyL = legacyL;
    out.legacyR = legacyR;
    out.firedBits = firedBits;
    return out;
  }
  return { legacyL, legacyR, firedBits };
}
