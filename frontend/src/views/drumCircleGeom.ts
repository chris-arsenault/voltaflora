import { clamp } from "../engine/values";

export const CIRCLE_SIZE = 560;
export const CIRCLE_CX = 280;
export const CIRCLE_CY = 280;
export const CLOCK_RADIUS = 248;
export const MAX_CIRCLE_PADS = 8;

const TAU = Math.PI * 2;
const TOP_OFFSET = -Math.PI / 2;

export interface Point {
  x: number;
  y: number;
}

/**
 * Compute concentric ring radius for pad slot `ringIndex` out of `ringCount` (1..8).
 * Inner rings hold foundational voices (Kick/Snare) while outer rings give hats
 * more circumferential room for 16th/triplet subdivisions.
 */
export function ringRadius(ringIndex: number, ringCount: number): number {
  const count = clamp(Math.round(ringCount), 1, MAX_CIRCLE_PADS);
  const idx = clamp(ringIndex, 0, count - 1);
  if (count === 1) return 188;
  const rMin = Math.max(68, 134 - count * 8);
  const rMax = 222;
  return rMin + (idx / (count - 1)) * (rMax - rMin);
}

/** Convert a tick in `[0, lenTicks)` to a clockwise angle in radians with 0 at 12 o'clock. */
export function tickToAngle(tick: number, lenTicks: number): number {
  const span = Math.max(1, lenTicks);
  const frac = (((tick % span) + span) % span) / span;
  return frac * TAU + TOP_OFFSET;
}

/** Convert polar coordinates to SVG `(x, y)` around `(CIRCLE_CX, CIRCLE_CY)`. */
export function polarPoint(radius: number, angle: number): Point {
  return {
    x: CIRCLE_CX + radius * Math.cos(angle),
    y: CIRCLE_CY + radius * Math.sin(angle),
  };
}

/** Convert a tick on a concentric ring to its SVG `(x, y)` point. */
export function tickPoint(tick: number, lenTicks: number, radius: number): Point {
  return polarPoint(radius, tickToAngle(tick, lenTicks));
}

/** Find the index in `hits` whose ring angle is closest to `angle` (radians). */
export function closestHitIndex(hits: readonly number[], lenTicks: number, angle: number): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < hits.length; i++) {
    const a = tickToAngle(hits[i], lenTicks);
    let diff = Math.abs(a - angle) % TAU;
    if (diff > Math.PI) diff = TAU - diff;
    if (diff < bestDist) {
      bestDist = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Compute visual angle including micro-timing nudge (`shift` in -240..+240 ticks),
 * capped to ±42% of one grid step so nudged hits stay visually anchored near their spoke.
 */
export function nudgedAngle(
  tick: number,
  shift: number,
  lenTicks: number,
  stepTicks: number
): number {
  const base = tickToAngle(tick, lenTicks);
  if (!shift) return base;
  const stepAngle = (stepTicks / Math.max(1, lenTicks)) * TAU;
  const frac = clamp(shift / 240, -1, 1);
  return base + frac * stepAngle * 0.42;
}

/** Convert SVG `(x, y)` back into a clockwise fraction `[0, 1)` starting at 12 o'clock. */
export function pointToFraction(x: number, y: number): number {
  const raw = Math.atan2(y - CIRCLE_CY, x - CIRCLE_CX) - TOP_OFFSET;
  return (((raw % TAU) + TAU) % TAU) / TAU;
}

/** Quantize an SVG `(x, y)` position to the nearest grid tick on a cycle of `lenTicks`. */
export function pointToTick(x: number, y: number, lenTicks: number, stepTicks: number): number {
  const steps = Math.max(1, Math.round(lenTicks / stepTicks));
  const idx = Math.round(pointToFraction(x, y) * steps) % steps;
  return Math.round(idx * stepTicks);
}

/** Distance from center of the circle stage. */
export function pointRadius(x: number, y: number): number {
  return Math.hypot(x - CIRCLE_CX, y - CIRCLE_CY);
}

/** Vertex dot radius scaled subtly by MIDI velocity `1..127`. */
export function vertexRadius(vel127: number, selected: boolean): number {
  const norm = clamp(vel127 / 127, 0.08, 1);
  return (selected ? 5.2 : 4.2) + norm * 4.4;
}

/** Outward velocity stem length for a vertex (`vel` 1..127). */
export function velocityStemLength(vel127: number): number {
  return 4 + clamp(vel127 / 127, 0.05, 1) * 16;
}

/** Map a radial pointer distance relative to `ringR` into a velocity in `[1/127, 1]`. */
export function radiusToVelocity(dist: number, ringR: number): number {
  const delta = dist - ringR;
  const norm = clamp((delta + 6) / 28, 1 / 127, 1);
  return Math.max(1, Math.round(norm * 127)) / 127;
}

/** Build SVG points string `"x1,y1 x2,y2 ..."` for a polygon connecting sorted ticks. */
export function polygonPointsAttr(points: readonly Point[]): string {
  return points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
}

/** Midpoint of a chord between two vertices (used for pull-to-insert vertex handle). */
export function edgeMidpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
}

/** Mid-arc tick between two sorted hit ticks along a cycle, snapped to `stepTicks`. */
export function midArcTick(
  fromTick: number,
  toTick: number,
  lenTicks: number,
  stepTicks: number
): number {
  const span = toTick > fromTick ? toTick - fromTick : lenTicks - fromTick + toTick;
  const raw = (fromTick + span * 0.5) % lenTicks;
  const steps = Math.max(1, Math.round(lenTicks / stepTicks));
  const idx = Math.round((raw / lenTicks) * steps) % steps;
  return Math.round(idx * stepTicks);
}

/**
 * Determine which slice of up to `MAX_CIRCLE_PADS` pads should be shown on the concentric
 * stage so kits with >8 pads always keep the selected pad visible.
 */
export function visiblePadRange(padCount: number, selectedLane: number): [number, number] {
  if (padCount <= MAX_CIRCLE_PADS) return [0, padCount];
  const page = Math.floor(clamp(selectedLane, 0, padCount - 1) / MAX_CIRCLE_PADS);
  const start = page * MAX_CIRCLE_PADS;
  return [start, Math.min(padCount, start + MAX_CIRCLE_PADS)];
}
