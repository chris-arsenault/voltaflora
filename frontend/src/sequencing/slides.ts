import { q } from "./music";

// A pin is [fraction of note duration, semitone offset from the written pitch].
// Moving or stretching a note preserves its contour. Bend remains a separate CV.
export function slideAt(pins: any, u: any) {
  let x = 0,
    y = 0;
  if (pins)
    for (let i = 0; i < pins.length; i++) {
      const p = pins[i];
      if (u <= p[0]) return y + (p[1] - y) * Math.max(0, (u - x) / (p[0] - x));
      x = p[0];
      y = p[1];
    }
  return y;
}
export function slidePitch(pitch: number, pins: any, u: any) {
  return Math.max(0, Math.min(127, pitch + slideAt(pins, u)));
}
export function validSlide(pins: any) {
  return (
    Array.isArray(pins) &&
    pins.length > 0 &&
    pins.length <= 128 &&
    pins.every(
      (p, i) =>
        Array.isArray(p) &&
        p.length === 2 &&
        Number.isFinite(p[0]) &&
        p[0] > (i ? pins[i - 1][0] : 0) &&
        p[0] <= 1 &&
        Number.isFinite(p[1]) &&
        Math.abs(p[1]) <= 127
    )
  );
}
export type VibratoSpec = [depthSt: number, rateHz: number, startU: number];
export type TrillSpec = [intervalSt: number, steps: number, startU: number];

export function validVibrato(v: unknown): v is VibratoSpec {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((x) => typeof x === "number" && Number.isFinite(x)) &&
    v[0] > 0 &&
    v[0] <= 4 &&
    v[1] >= 0.5 &&
    v[1] <= 20 &&
    v[2] >= 0 &&
    v[2] < 1
  );
}

export function validTrill(t: unknown): t is TrillSpec {
  return (
    Array.isArray(t) &&
    t.length === 3 &&
    t.every((x) => typeof x === "number" && Number.isFinite(x)) &&
    Math.abs(t[0]) >= 0.05 &&
    Math.abs(t[0]) <= 24 &&
    Number.isInteger(t[1]) &&
    t[1] >= 2 &&
    t[1] <= 32 &&
    t[2] >= 0 &&
    t[2] < 1
  );
}

export function vibratoOffset(
  vibrato: readonly [number, number, number] | undefined,
  u: number,
  durationSec: number
): number {
  if (!vibrato || u < vibrato[2]) return 0;
  const [depth, rate, startU] = vibrato;
  const bloom = Math.max(0.08, (1 - startU) * 0.3);
  const fade = Math.min(1, (u - startU) / bloom);
  const elapsed = Math.max(0, (u - startU) * durationSec);
  return depth * fade * Math.sin(2 * Math.PI * rate * elapsed);
}

export function trillOffset(
  trill: readonly [number, number, number] | undefined,
  u: number
): number {
  if (!trill || u < trill[2]) return 0;
  const [interval, steps, startU] = trill;
  const span = Math.max(1e-6, 1 - startU);
  const pos = Math.min(steps - 1e-6, ((u - startU) / span) * steps);
  const idx = Math.floor(pos);
  const frac = pos - idx;
  const cur = idx % 2 === 1 ? interval : 0;
  if (idx + 1 >= steps || frac < 0.86) return cur;
  const next = (idx + 1) % 2 === 1 ? interval : 0;
  const t = (frac - 0.86) / 0.14;
  return cur + (next - cur) * (t * t * (3 - 2 * t));
}

export function notePitchAt(
  pitch: number,
  mark: Record<string, unknown> | undefined,
  u: number,
  durationSec = 0.5
): number {
  const base = slidePitch(pitch, mark?.slides, u);
  if (!mark?.vibrato && !mark?.trill) return base;
  const tri = trillOffset(mark.trill as TrillSpec | undefined, u);
  const vib = vibratoOffset(mark.vibrato as VibratoSpec | undefined, u, durationSec);
  return Math.max(0, Math.min(127, base + tri + vib));
}

export function drawVibrato(
  n: [number, number, number, number, Record<string, unknown>],
  startU: number,
  dyPx: number,
  dxPx: number,
  rowH: number
): VibratoSpec {
  const depth = Math.max(
    0.1,
    Math.min(2.5, Math.round((Math.abs(dyPx) / Math.max(8, rowH)) * 10) / 10)
  );
  const rate = Math.max(1.5, Math.min(14, Math.round((5.5 + dxPx / 28) * 2) / 2));
  const start = startU < 0.12 ? 0 : Math.round(Math.max(0, Math.min(0.85, startU)) * 100) / 100;
  const spec: VibratoSpec = [depth, rate, start];
  n[4].vibrato = spec;
  return spec;
}

export function drawTrill(
  n: [number, number, number, number, Record<string, unknown>],
  targetPitch: number,
  startU: number,
  dxPx: number,
  fallbackInterval = 2
): TrillSpec {
  const rawInterval = Math.round((targetPitch - n[1]) * 100) / 100;
  const interval =
    Math.abs(rawInterval) >= 0.05 ? Math.max(-24, Math.min(24, rawInterval)) : fallbackInterval;
  const steps = Math.max(2, Math.min(24, Math.round(6 + dxPx / 18)));
  const start = startU < 0.12 ? 0 : Math.round(Math.max(0, Math.min(0.85, startU)) * 100) / 100;
  const spec: TrillSpec = [interval, steps, start];
  n[4].trill = spec;
  return spec;
}

export function applyStrum(
  group: Array<[number, number, number, number, Record<string, unknown>]>,
  before: Array<[number, number, number]>,
  downward: boolean,
  spanSixteenths: number,
  maxEnd: number
): void {
  if (group.length < 2) return;
  const order = group
    .map((_, i) => i)
    .sort((a, b) => (downward ? before[b][1] - before[a][1] : before[a][1] - before[b][1]));
  const anchor = Math.min(...before.map((b) => b[0]));
  const span = Math.max(0, spanSixteenths);
  const denom = Math.max(1, order.length - 1);
  for (let rank = 0; rank < order.length; rank++) {
    const idx = order[rank];
    const [origStart, , origDur] = before[idx];
    const origEnd = origStart + origDur;
    const offset = (rank / denom) * span;
    const nextStart = q(
      Math.min(anchor + offset, Math.max(origStart, origEnd - 1 / 240), maxEnd - 1 / 240)
    );
    group[idx][0] = nextStart;
    group[idx][2] = Math.max(1 / 240, q(origEnd - nextStart));
  }
}

// Drawing from a point replaces the contour to its right. Existing pins
// retain their original times when the gesture extends the note.
export function drawSlide(n: any, source: any, from: any, to: any, target: any) {
  const len = source[2],
    old = source[4].slides;
  const a = Math.max(0, Math.min(len, from)),
    b = Math.max(a + 1 / 240, to);
  n[2] = Math.max(len, b);
  const pins = [];
  for (const [x, y] of old || []) if (x * len < a - 1e-6) pins.push([(x * len) / n[2], y]);
  if (a > 0) pins.push([a / n[2], slideAt(old, a / len)]);
  pins.push([b / n[2], Math.round((target - n[1]) * 100) / 100]);
  if (pins.length > 128) return;
  if (pins.some((p) => p[1] !== 0)) n[4].slides = pins;
  else delete n[4].slides;
}
