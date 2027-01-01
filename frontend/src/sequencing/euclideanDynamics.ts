import { clamp } from "../engine/values";
import { euclideanSteps } from "./euclidean";
import { ensureDrumHit, type DrumLaneCopy } from "../views/drumSculptMath";

const byOrder = (a: number, b: number) => a - b;

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function cloneWithVel(
  lane: DrumLaneCopy,
  lenTicks: number,
  velFor: (tick: number, idx: number, inCycle: readonly number[]) => number
): DrumLaneCopy {
  const inCycle = lane.hits.filter((t) => t >= 0 && t < lenTicks).sort(byOrder);
  const nextSteps = structuredClone(lane.steps || {});
  inCycle.forEach((tick, idx) => {
    const v127 = clamp(Math.round(velFor(tick, idx, inCycle)), 1, 127);
    nextSteps[tick] = { ...(nextSteps[tick] || {}), vel: v127 / 127 };
  });
  return { hits: [...lane.hits].sort(byOrder), steps: nextSteps };
}

/**
 * Simple "every other soft" / every-Nth interval dynamics across active hits.
 */
export function applyEveryNthSoft(
  lane: DrumLaneCopy,
  lenTicks: number,
  interval: number,
  offset: number,
  accentVel127: number,
  ghostVel127: number,
  invert = false
): DrumLaneCopy {
  const n = clamp(Math.round(interval), 2, 8);
  const off = mod(Math.round(offset), n);
  return cloneWithVel(lane, lenTicks, (_t, idx) => {
    const match = mod(idx - off, n) === 0;
    const isAccent = invert ? !match : match;
    return isAccent ? accentVel127 : ghostVel127;
  });
}

/**
 * Map radial contrast depth `0..1` (center = 0 flat, outer edge = 1 deep ghosts)
 * to a ghost-note MIDI velocity (`accentVel127` down to `24`).
 */
export function depthToGhostVel(depth: number, accentVel127 = 124, floorVel127 = 24): number {
  const d = clamp(depth, 0, 1);
  return Math.round(accentVel127 - d * (accentVel127 - floorVel127));
}

/**
 * Distribute `accentCount` loud accents Euclideanly over the pad's existing hits,
 * turning non-accented hits into ghost notes at `ghostVel127`.
 */
export function applyEuclideanAccents(
  lane: DrumLaneCopy,
  lenTicks: number,
  accentCount: number,
  rotation: number,
  accentVel127 = 124,
  ghostVel127 = 42
): { lane: DrumLaneCopy; accentedTicks: number[] } {
  const inCycle = lane.hits.filter((t) => t >= 0 && t < lenTicks).sort(byOrder);
  if (!inCycle.length) {
    return {
      lane: { hits: [...lane.hits], steps: structuredClone(lane.steps || {}) },
      accentedTicks: [],
    };
  }
  const k = clamp(Math.round(accentCount), 0, inCycle.length);
  const accentIdxs = new Set(euclideanSteps(k, inCycle.length, rotation));
  const accentedTicks: number[] = [];
  const next = cloneWithVel(lane, lenTicks, (tick, idx) => {
    if (accentIdxs.has(idx)) {
      accentedTicks.push(tick);
      return accentVel127;
    }
    return ghostVel127;
  });
  return { lane: next, accentedTicks };
}

/**
 * Compute the visually indented radius for a polygon vertex based on its velocity (1..127).
 * Full accents sit slightly proud of the ring (+2.5px); ghost notes pinch inward toward center
 * without crossing into an adjacent concentric ring.
 */
export function velocityPinchRadius(ringR: number, vel127: number, maxIndent: number): number {
  const norm = clamp(vel127 / 127, 0, 1);
  const indent = clamp(maxIndent, 8, 28);
  const offset = (norm - 0.85) * (indent / 0.85);
  return Math.max(48, ringR + clamp(offset, -indent, 2.8));
}

/** Map a radial distance across `[innerR, outerR]` into MIDI velocity `16..127`. */
export function brushRadiusToVelocity(dist: number, innerR: number, outerR: number): number {
  const span = Math.max(1, outerR - innerR);
  const norm = clamp((dist - innerR) / span, 0, 1);
  const v127 = Math.round(16 + norm * (127 - 16));
  return clamp(v127, 1, 127) / 127;
}

/** Compute a safe inward pinch depth given the number of concentric rings. */
export function ringMaxIndent(ringCount: number): number {
  if (ringCount <= 3) return 24;
  if (ringCount <= 5) return 19;
  return 15;
}

/** Estimate how many hits in `lane` are currently accented (vel >= 90/127). */
export function inferAccentCount(orig: DrumLaneCopy, lenTicks: number): number {
  const inCycle = orig.hits.filter((t) => t >= 0 && t < lenTicks);
  if (!inCycle.length) return 0;
  const loud = inCycle.filter((t) => {
    const v = orig.steps?.[t]?.vel;
    return typeof v !== "number" || Math.round(v * 127) >= 90;
  }).length;
  return clamp(loud, 1, inCycle.length);
}

/** Proportionally scale all active hit velocities in a polygon by `factor`. */
export function scalePolygonVelocities(
  orig: DrumLaneCopy,
  lenTicks: number,
  factor: number
): DrumLaneCopy {
  const nextSteps = structuredClone(orig.steps || {});
  for (const tick of orig.hits) {
    if (tick < 0 || tick >= lenTicks) continue;
    const base = typeof orig.steps?.[tick]?.vel === "number" ? Number(orig.steps[tick].vel) : 1;
    const scaled = clamp(Math.round(base * factor * 127), 1, 127) / 127;
    nextSteps[tick] = { ...(nextSteps[tick] || {}), vel: scaled };
  }
  return { hits: [...orig.hits], steps: nextSteps };
}

/** Blend the two endpoint hit velocities of a polygon edge toward `targetVel01`. */
export function pinchEdgeVelocities(
  orig: DrumLaneCopy,
  tickA: number,
  tickB: number,
  weightA: number,
  targetVel01: number
): DrumLaneCopy {
  const next: DrumLaneCopy = {
    hits: [...orig.hits],
    steps: structuredClone(orig.steps || {}),
  };
  const blend = (tick: number, weight: number) => {
    const base = typeof orig.steps?.[tick]?.vel === "number" ? Number(orig.steps[tick].vel) : 1;
    const blended = base + (targetVel01 - base) * clamp(weight, 0.35, 1);
    ensureDrumHit(next, tick).vel = clamp(Math.round(blended * 127), 1, 127) / 127;
  };
  blend(tickA, 0.35 + weightA * 0.65);
  if (tickB !== tickA) blend(tickB, 0.35 + (1 - weightA) * 0.65);
  return next;
}
