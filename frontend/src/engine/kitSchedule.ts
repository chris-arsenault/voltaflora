import { drumNumber, rowSpan } from "../sequencing/drumPatterns";
import { drumEvents, everyMatches, unit as stepUnit } from "../sequencing/music";
import { drumSample } from "../sequencing/rhythm";
import { clamp } from "./values";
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
  every?: string;
  cycleOffset?: number;
  flam?: number;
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
  pendingTrigger?: ScheduledDrumHit;
  manualActive?: boolean;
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

function hitHash(cycle: number, tick: number, seedBase: number, salt = 0): number {
  let seed =
    Math.imul(cycle + 1, 2654435761) ^
    Math.imul(tick + 1, 2246822519) ^
    Math.imul(salt + 1, 374761393) ^
    seedBase;
  seed = Math.imul(seed ^ (seed >>> 16), 3266489917);
  return (seed >>> 0) / 4294967296;
}

const HUMANIZE_MAX_TICKS = 16;

function hitTimingOffset(row: DrumRow, j: number, hit: ScheduledDrumHit, cycle: number): number {
  const amt = (row.human ?? 0) / 100;
  if (amt <= 0) return 0;
  const r = hitHash(cycle + (hit.cycleOffset ?? 0), hit.tick, row.seed ?? j, 11);
  return (r * amt * HUMANIZE_MAX_TICKS) / stepUnit;
}

function hitHumanizedVelocity(
  row: DrumRow,
  j: number,
  hit: ScheduledDrumHit,
  cycle: number
): number {
  const amt = (row.human ?? 0) / 100;
  if (amt <= 0) return hit.vel;
  const r = hitHash(
    cycle + (hit.cycleOffset ?? 0),
    hit.tick,
    row.seed ?? j,
    29 + (hit.index ?? 0) * 7 + (hit.flam ?? 0)
  );
  return clamp(hit.vel * (1 + amt * 0.22 * (r * 2 - 1)), 1 / 127, 1);
}

function hitPassesChance(
  row: DrumRow,
  j: number,
  hit: ScheduledDrumHit,
  absBarTime: number,
  length: number
): boolean {
  const cycle =
    Math.floor(absBarTime / (row.span || length * (row.bars || 1))) + (hit.cycleOffset ?? 0);
  if (!everyMatches(hit.every, cycle)) return false;
  if (hit.chance >= 100) return true;
  return hitHash(cycle, hit.tick, row.seed ?? j) < hit.chance / 100;
}

function seekWrappedEventIndex(
  events: readonly ScheduledDrumHit[],
  time: number,
  row?: DrumRow,
  j = 0,
  cycle = 0
): number {
  let idx = 0;
  while (
    idx < events.length &&
    events[idx].start + (row ? hitTimingOffset(row, j, events[idx], cycle) : 0) < time - 0.001
  )
    idx++;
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
  const cycle = Math.floor(absBarTime / d.span);
  const wrapped = pattern !== d.number || time < d.prev;
  let idx = wrapped ? seekWrappedEventIndex(events, time, d.row, j, cycle) : d.next;
  while (
    idx < events.length &&
    events[idx].start + hitTimingOffset(d.row, j, events[idx], cycle) <= time + 0.000001
  ) {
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

function applyRowHit(d: KitRowSlot, hit: ScheduledDrumHit, mainFrame: number, vel: number): void {
  if (!d.silent) {
    d.strikes = (d.strikes || 0) + 1;
    d.lastStrike = mainFrame;
  }
  d.event.sample = hit.sample;
  d.hit = hit;
  d.age = 0;
  d.vol = vel;
  d.sound = hit.sound;
  d.fired = true;
  d.event.pitch = hit.pitch;
  d.event.velocity = vel;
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
  const cycle = Math.floor(absBarTime / d.span);
  if (pattern !== d.number) {
    d.number = pattern;
    d.events = d.bank[pattern] || d.bank[0];
    d.prev = Infinity;
  }
  const evs = d.events!;
  d.fired = false;
  if (time < d.prev) d.next = seekWrappedEventIndex(evs, time, d.row, j, cycle);
  d.prev = time;
  while (
    d.next < evs.length &&
    evs[d.next].start + hitTimingOffset(d.row, j, evs[d.next], cycle) <= time + 0.000001
  ) {
    const hit = evs[d.next++];
    if (hitPassesChance(d.row, j, hit, absBarTime, length)) {
      applyRowHit(d, hit, mainFrame, hitHumanizedVelocity(d.row, j, hit, cycle));
    }
  }
}

function shouldRenderLegacyDrumSample(d: KitRowSlot): boolean {
  if (d.part || d.silent || d.row.target) return false;
  return d.age < 0.75 || Boolean(d.row.insert?.length);
}

function recordRowFiredBit(kit: KitRowSlot[], d: KitRowSlot, j: number): number {
  if (d.fired && !d.silent) {
    if (d.part) applyChokeGroup(kit, d);
    return j < 32 ? (1 << j) >>> 0 : 0;
  }
  return 0;
}

export function hasPendingManualKitHit(kit: readonly KitRowSlot[] | undefined): boolean {
  return Boolean(kit?.some((d) => d.pendingTrigger));
}
export function triggerKitPad(
  kit: readonly KitRowSlot[] | undefined,
  padIdx: number,
  velocity: number
): boolean {
  const d = kit?.[padIdx];
  if (!d) return false;
  const { sound = 7, sample } = d.row;
  const pitch = Number(d.row.pitch ?? 36);
  const vel = clamp(velocity);
  d.pendingTrigger = { start: 0, tick: 0, chance: 100, vel, sound, pitch, sample };
  d.manualActive = true;
  return true;
}
function consumeManualHit(d: KitRowSlot, frame: number): void {
  const hit = d.pendingTrigger;
  if (!hit) return;
  d.pendingTrigger = undefined;
  applyRowHit(d, hit, frame, hit.vel);
}

export interface KitFrameStepResult {
  legacyL: number;
  legacyR: number;
  firedBits: number;
}

function renderLegacySample(d: KitRowSlot, out: KitFrameStepResult): void {
  if (!shouldRenderLegacyDrumSample(d)) return;
  const x = (drumSample(d.sound ?? 7, d.age) ?? 0) * d.vol * (d.row.level ?? 1);
  out.legacyL += d.fx[0](x);
  out.legacyR += d.fx[1](x);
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
  patternOverride?: number,
  running = true
): KitFrameStepResult {
  const pattern = patternOverride ?? drumNumber(g, bar % g.bars);
  const absBarTime = bar * length + t;
  const invSr = 1 / sr;
  const res = out ?? { legacyL: 0, legacyR: 0, firedBits: 0 };
  res.legacyL = res.legacyR = res.firedBits = 0;
  for (let j = 0; j < kit.length; j++) {
    const d = kit[j];
    if (running) triggerDueHitsOnRow(d, j, pattern, absBarTime, length, mainFrame);
    else d.fired = false;
    consumeManualHit(d, mainFrame);
    if (j < 3) dr[j] = d.silent ? 9 : d.age;
    publishHit(d, sr);
    res.firedBits |= recordRowFiredBit(kit, d, j);
    renderLegacySample(d, res);
    d.age += invSr;
  }
  return res;
}
