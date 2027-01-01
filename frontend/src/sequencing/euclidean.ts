import type { DrumLaneCopy } from "../views/drumSculptMath";

export interface EuclideanInfo {
  pulses: number;
  steps: number;
  rotation: number;
  exact: boolean;
}

const byOrder = (a: number, b: number) => a - b;

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function bjorklundPattern(k: number, n: number): number[] {
  let groups: number[][] = Array.from({ length: n }, (_, i) => [i < k ? 1 : 0]);
  let split = k;
  while (groups.length - split > 1 && split > 0) {
    const rem = groups.length - split;
    const pairs = Math.min(split, rem);
    const next: number[][] = [];
    for (let i = 0; i < pairs; i++) {
      next.push([...groups[i], ...groups[groups.length - 1 - i]]);
    }
    for (let i = pairs; i < groups.length - pairs; i++) next.push(groups[i]);
    groups = next;
    split = pairs;
    if (rem <= 1) break;
  }
  return groups.flat();
}

/**
 * Bjorklund's algorithm distributing `pulses` evenly across `steps`.
 * Returns sorted step indices in `[0, steps - 1]` rotated clockwise by `rotation`.
 */
export function euclideanSteps(pulses: number, steps: number, rotation = 0): number[] {
  const n = Math.max(1, Math.round(steps));
  const k = Math.max(0, Math.min(n, Math.round(pulses)));
  if (k === 0) return [];
  if (k === n) return Array.from({ length: n }, (_, i) => i);

  const pattern = bjorklundPattern(k, n);
  const rot = mod(Math.round(rotation), n);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (pattern[i]) out.push(mod(i + rot, n));
  }
  return out.sort(byOrder);
}

/**
 * Generate tick positions for a Euclidean rhythm on a pad with cycle length `lenTicks`
 * and grid step size `stepTicks`.
 */
export function euclideanTicks(
  pulses: number,
  lenTicks: number,
  stepTicks: number,
  rotation = 0
): number[] {
  const steps = Math.max(1, Math.round(lenTicks / stepTicks));
  return euclideanSteps(pulses, steps, rotation)
    .map((idx) => Math.round(idx * stepTicks))
    .filter((t) => t >= 0 && t < lenTicks)
    .sort(byOrder);
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Inspect a pad's existing ticks and infer its Euclidean pulse count, step count,
 * rotation, and whether the hits exactly match a Euclidean distribution.
 */
export function inferEuclidean(
  hits: readonly number[],
  lenTicks: number,
  stepTicks: number
): EuclideanInfo {
  const steps = Math.max(1, Math.round(lenTicks / stepTicks));
  const inCycle = hits
    .filter((t) => t >= 0 && t < lenTicks)
    .slice()
    .sort(byOrder);
  const pulses = inCycle.length;
  if (pulses === 0) return { pulses: 0, steps, rotation: 0, exact: true };
  if (pulses <= steps) {
    for (let r = 0; r < steps; r++) {
      const candidate = euclideanTicks(pulses, lenTicks, stepTicks, r);
      if (sameNumbers(candidate, inCycle)) {
        return { pulses, steps, rotation: r, exact: true };
      }
    }
  }
  const firstIdx = mod(Math.round(inCycle[0] / stepTicks), steps);
  return { pulses, steps, rotation: firstIdx, exact: false };
}

/**
 * Replace a lane's hits with a Euclidean pattern while keeping per-step locks
 * on ticks that remain active (and keeping any out-of-cycle hits untouched).
 */
export function applyEuclideanPattern(
  lane: DrumLaneCopy,
  pulses: number,
  lenTicks: number,
  stepTicks: number,
  rotation: number
): DrumLaneCopy {
  const generated = euclideanTicks(pulses, lenTicks, stepTicks, rotation);
  const overflow = lane.hits.filter((t) => t >= lenTicks);
  const nextHits = [...generated, ...overflow].sort(byOrder);
  const nextSteps: Record<number, Record<string, unknown>> = {};
  for (const t of nextHits) {
    if (lane.steps?.[t]) nextSteps[t] = structuredClone(lane.steps[t]);
  }
  return { hits: nextHits, steps: nextSteps };
}

/**
 * Rotate all in-cycle hits and their per-hit locks by `deltaTicks` modulo `lenTicks`.
 */
export function rotatePolygonTicks(
  lane: DrumLaneCopy,
  deltaTicks: number,
  lenTicks: number
): DrumLaneCopy {
  const shift = Math.round(deltaTicks);
  if (shift === 0 || lenTicks <= 0) {
    return { hits: [...lane.hits], steps: structuredClone(lane.steps || {}) };
  }
  const move = (t: number) => (t >= lenTicks ? t : mod(Math.round(t + shift), Math.ceil(lenTicks)));
  const nextSteps: Record<number, Record<string, unknown>> = {};
  const seen = new Set<number>();
  const nextHits: number[] = [];
  for (const t of lane.hits) {
    const nt = move(t);
    if (!seen.has(nt)) {
      seen.add(nt);
      nextHits.push(nt);
    }
    if (lane.steps?.[t]) nextSteps[nt] = structuredClone(lane.steps[t]);
  }
  nextHits.sort(byOrder);
  return { hits: nextHits, steps: nextSteps };
}

/**
 * Move a single polygon vertex from `fromTick` to `toTick`, carrying its expression locks.
 * If `toTick` already holds another vertex, the move is skipped so hits are not merged silently.
 */
export function movePolygonVertex(
  lane: DrumLaneCopy,
  fromTick: number,
  toTick: number,
  lenTicks: number
): { lane: DrumLaneCopy; moved: boolean } {
  const target = mod(Math.round(toTick), Math.ceil(lenTicks));
  if (target === fromTick || !lane.hits.includes(fromTick) || lane.hits.includes(target)) {
    return {
      lane: { hits: [...lane.hits], steps: structuredClone(lane.steps || {}) },
      moved: false,
    };
  }
  const nextHits = lane.hits.map((t) => (t === fromTick ? target : t)).sort(byOrder);
  const nextSteps = structuredClone(lane.steps || {});
  if (nextSteps[fromTick]) {
    nextSteps[target] = nextSteps[fromTick];
    delete nextSteps[fromTick];
  }
  return { lane: { hits: nextHits, steps: nextSteps }, moved: true };
}

/** Insert a new vertex at `tick` if not already present. */
export function insertPolygonVertex(lane: DrumLaneCopy, tick: number): DrumLaneCopy {
  const nextHits = lane.hits.includes(tick) ? [...lane.hits] : [...lane.hits, tick].sort(byOrder);
  const nextSteps = structuredClone(lane.steps || {});
  if (!nextSteps[tick]) nextSteps[tick] = {};
  return { hits: nextHits, steps: nextSteps };
}

/** Remove an existing vertex and its step locks at `tick`. */
export function deletePolygonVertex(lane: DrumLaneCopy, tick: number): DrumLaneCopy {
  const nextHits = lane.hits.filter((t) => t !== tick);
  const nextSteps = structuredClone(lane.steps || {});
  delete nextSteps[tick];
  return { hits: nextHits, steps: nextSteps };
}

const TRIPLET_PAIR: Record<string, string> = {
  "1/4": "1/4T",
  "1/4T": "1/4",
  "1/8": "1/8T",
  "1/8T": "1/8",
  "1/16": "1/16T",
  "1/16T": "1/16",
  "1/32": "1/32T",
  "1/32T": "1/32",
};

export function toggleTripletDivision(division: string): string {
  return TRIPLET_PAIR[division] ?? division;
}

export function setBaseDivision(current: string, base: "1/8" | "1/16"): string {
  const isTriplet = current.endsWith("T");
  return isTriplet ? `${base}T` : base;
}
