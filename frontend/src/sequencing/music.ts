import type { Session, DrumRow } from "../engine/model";
import { count, divisions } from "./rhythm";
import { clamp } from "../engine/values";
import { qp, scaleGroups, scales } from "./scales";
export { qp, scaleGroups, scales };
// Serialized positions stay in sixteenth units for v1–6. All editors and
// schedulers round via a common 960 PPQ clock, including triplet grids.
export const PPQ = 960,
  unit = PPQ / 4,
  q = (t: number) => Math.round(t * unit) / unit;
export const grids: Record<string, number> = {
  ...Object.fromEntries(Object.entries(divisions).map(([k, v]) => [k, v / 6])),
  "1/1": 16,
  "1/2": 8,
  "1/2.": 12,
  "1/4.": 6,
  "1/8.": 3,
  "1/16.": 1.5,
  "1/64": 0.25,
  "1/16 quint": 0.8,
};
export const rid = () => crypto.randomUUID().slice(0, 12);
export function identity(notes: any) {
  for (const n of notes) {
    n[4] ??= {};
    n[4].id ??= rid();
  }
  return notes;
}
export function duplicate(notes: any, offset: number) {
  const ids = new Map(identity(notes).map((n: any) => [n[4].id, rid()]));
  return structuredClone(notes).map((n: any) => {
    n[0] = q(n[0] + offset);
    const m = n[4];
    m.id = ids.get(m.id);
    if (m.to) m.to = ids.get(m.to);
    return n;
  });
}
export function rng(seed: number) {
  let x = seed >>> 0;
  return () => (x = (Math.imul(1664525, x) + 1013904223) >>> 0) / 4294967296;
}
export const defaults: Record<string, any> = {
  root: 0,
  scale: "Minor",
  seed: 42,
  step: "1/8",
  density: 80,
  voices: 1,
  invert: 0,
  motif: 4,
  variation: 35,
  oct: 36,
  progression: "1 6 4 5",
  length: 82,
  human: 25,
};
export function generate(opts: any, from: any, to: any, bar: number) {
  const o = { ...defaults, ...opts },
    rand = rng(o.seed),
    s = scales[o.scale],
    step = grids[o.step];
  const prog = o.progression
    .split(/\s+/)
    .map(Number)
    .filter((x: number) => Number.isInteger(x) && x > 0 && x <= 12);
  const key = (i: number) => qp(o.oct + o.root + 12 * Math.floor(i / s.length) + s[i % s.length]);
  const motif = Array.from({ length: o.motif }, () => [
    Math.floor(rand() * 5),
    rand() * 100,
    rand(),
  ]);
  const notes: import("../engine/model").Note[] = [];
  for (let j = 0; j * step < to - from - 1e-7; j++) {
    const t = q(from + j * step),
      [d, p, r] = motif[j % o.motif],
      change = j >= o.motif && rand() * 100 < o.variation;
    if (j && (change ? rand() * 100 : p) >= o.density) continue;
    const degree =
      (prog[Math.floor(t / bar) % prog.length] || 1) -
      1 +
      (j % o.motif === 0 ? 0 : change ? Math.floor(rand() * 6) : d);
    for (let v = 0; v < o.voices; v++) {
      const pitch = key(degree + 2 * v) + (v < o.invert ? 12 : 0);
      notes.push([
        t,
        Math.min(127, pitch),
        q(Math.min(to - t, step * clamp((o.length + (r - 0.5) * o.human) / 100, 0.05, 1))),
        clamp(0.73 + ((rand() - 0.5) * o.human) / 100 + (j % o.motif ? 0 : 0.14), 0.1, 1),
        { voice: v + 1 },
      ]);
    }
  }
  return notes;
}
export function duration(g: Session) {
  return Math.max(
    1,
    ...[g, ...g.layers].map((x) => (x.offset || 0) + (x.bars || 1) * (x.repeats || 1)),
    ...g.drums.map((d) => d.bars || 1)
  );
}
export function combineTies(notes: any, origins?: any) {
  const byId = new Map<string, any>(
      notes.filter((n: any) => n[4]?.id).map((n: any) => [n[4].id, n])
    ),
    skip = new Set(),
    result = [];
  for (const src of notes.slice().sort((a: any, b: any) => a[0] - b[0])) {
    if (skip.has(src)) continue;
    const n = src.slice();
    let m = n[4];
    while (m?.tie && m.to) {
      const b = byId.get(m.to);
      if (!b || skip.has(b) || Math.abs(n[1] - b[1]) > 1e-4 || q(n[0] + n[2]) !== q(b[0])) break;
      origins?.set(b[4].id, src[4].id);
      n[2] = q(n[2] + b[2]);
      skip.add(b);
      m = b[4];
      n[4] = { ...n[4], tie: false, to: m.to, slur: m.slur };
    }
    result.push(n);
  }
  return result;
}
export const rollShapes = ["even", "build", "fade", "rush", "bounce", "rise"] as const;
export type RollShape = (typeof rollShapes)[number];
export const flamTicks = [0, 24, 42, 66] as const;

export function parseEvery(spec: unknown): [number, number] | null {
  if (typeof spec !== "string") return null;
  const m = /^([1-9]|1[0-6]):([2-9]|1[0-6])$/.exec(spec);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a <= b ? [a, b] : null;
}

export function everyMatches(spec: string | undefined, cycle: number): boolean {
  if (!spec) return true;
  const parsed = parseEvery(spec);
  if (!parsed) return true;
  const [a, b] = parsed;
  return ((cycle % b) + b) % b === a - 1;
}

function rollSubhit(
  shape: RollShape,
  j: number,
  n: number
): { frac: number; velScale: number; pitchDelta: number } {
  if (n <= 1 || shape === "even") return { frac: j / Math.max(1, n), velScale: 1, pitchDelta: 0 };
  const u = j / (n - 1);
  const f = j / n;
  switch (shape) {
    case "build":
      return { frac: f, velScale: 0.28 + 0.72 * u, pitchDelta: 0 };
    case "fade":
      return { frac: f, velScale: 1 - 0.75 * u, pitchDelta: 0 };
    case "rush":
      return { frac: 1 - Math.pow(1 - f, 1.75), velScale: 0.32 + 0.68 * u, pitchDelta: 0 };
    case "bounce":
      return { frac: Math.pow(f, 1.75), velScale: 1 - 0.72 * u, pitchDelta: 0 };
    case "rise":
      return { frac: 1 - Math.pow(1 - f, 1.75), velScale: 0.35 + 0.65 * u, pitchDelta: j };
  }
}

function wrapEventStart(
  rawStart: number,
  limit: number
): { start: number; cycleOffset: number } | null {
  const cycleOffset = rawStart < 0 ? 1 : 0;
  let start = q(rawStart);
  if (start < 0 || start >= limit) start = q(((start % limit) + limit) % limit);
  return start >= 0 && start < limit ? { start, cycleOffset } : null;
}

interface DrumEventRecord {
  start: number;
  tick: number;
  sample: unknown;
  index: number;
  repeat: number;
  shift: number;
  chance: number;
  every: string | undefined;
  cycleOffset: number;
  flam: number;
  vel: number;
  sound: number;
  pitch: number;
}

interface DrumStepEmitCtx {
  row: DrumRow;
  tick: number;
  base: number;
  stepLen: number;
  limit: number;
  out: DrumEventRecord[];
}

function buildDrumEvent(
  row: DrumRow,
  tick: number,
  h: Record<string, unknown>,
  pos: { start: number; cycleOffset: number },
  strike: { index: number; repeat: number; vel: number; pitch: number; isFlam: boolean }
): DrumEventRecord {
  return {
    start: pos.start,
    tick,
    sample: h.sound,
    index: strike.index,
    repeat: strike.repeat,
    shift: Number(h.shift ?? 0),
    chance: typeof h.chance === "number" ? h.chance : 100,
    every: typeof h.every === "string" ? h.every : undefined,
    cycleOffset: pos.cycleOffset,
    flam: strike.isFlam ? 1 : 0,
    vel: clamp(strike.vel, 1 / 127, 1),
    sound: typeof h.sound === "number" ? h.sound : row.sound,
    pitch: clamp(strike.pitch, 0, 127),
  };
}

interface ResolvedStepParams {
  h: Record<string, unknown>;
  repeat: number;
  shape: RollShape;
  baseVel: number;
  basePitch: number;
  flam: number;
  anchor: number;
}

function resolveStepParams(row: DrumRow, tick: number, base: number): ResolvedStepParams {
  const h = (row.steps?.[tick] || {}) as Record<string, unknown>;
  const repeat = Number(h.repeat) || 1;
  const shape: RollShape = rollShapes.includes(h.roll as RollShape)
    ? (h.roll as RollShape)
    : "even";
  const baseVel = typeof h.vel === "number" ? h.vel : 1;
  const basePitch = typeof h.pitch === "number" ? h.pitch : Number(row.pitch ?? 36);
  const flam = flamTicks[clamp(Math.round(Number(h.flam) || 0), 0, 3)];
  const anchor = base + tick / 6 + (Number(h.shift) || 0) / unit;
  return { h, repeat, shape, baseVel, basePitch, flam, anchor };
}

function emitDrumStepHits({ row, tick, base, stepLen, limit, out }: DrumStepEmitCtx): void {
  const { h, repeat, shape, baseVel, basePitch, flam, anchor } = resolveStepParams(row, tick, base);
  const emit = (rawStart: number, index: number, vel: number, pitch: number, isFlam: boolean) => {
    const pos = wrapEventStart(rawStart, limit);
    if (pos) out.push(buildDrumEvent(row, tick, h, pos, { index, repeat, vel, pitch, isFlam }));
  };

  if (flam > 0) {
    const first = rollSubhit(shape, 0, repeat);
    emit(anchor - flam / unit, 0, baseVel * first.velScale * 0.45, basePitch, true);
  }
  for (let j = 0; j < repeat; j++) {
    const sub = rollSubhit(shape, j, repeat);
    emit(anchor + sub.frac * stepLen, j, baseVel * sub.velScale, basePitch + sub.pitchDelta, false);
  }
}

function stepFiresInCycle(
  h: Record<string, unknown> | undefined,
  cycle: number,
  rand: () => number,
  single: boolean
): boolean {
  if (single) return true;
  if (!everyMatches(h?.every as string | undefined, cycle)) return false;
  const chance = typeof h?.chance === "number" ? h.chance : 100;
  return rand() < chance / 100;
}

function compareDrumEvents(a: DrumEventRecord, b: DrumEventRecord): number {
  return a.start - b.start || b.flam - a.flam;
}

export function drumEvents(row: DrumRow, g: any, cycles = 1, single = false) {
  const span = row.span || count(g) * (row.bars || 1),
    rand = rng(row.seed ?? 42),
    out: DrumEventRecord[] = [];
  const limit = single ? span : cycles * count(g);
  const hits = row.hits.filter((t: number) => t / 6 < span);
  const stepLen = divisions[row.division] / 6;
  for (let base = 0; base < limit - 1e-6; base += span) {
    const cycle = Math.round(base / span);
    for (const tick of hits) {
      if (stepFiresInCycle(row.steps?.[tick], cycle, rand, single))
        emitDrumStepHits({ row, tick, base, stepLen, limit, out });
    }
  }
  return out.sort(compareDrumEvents);
}
