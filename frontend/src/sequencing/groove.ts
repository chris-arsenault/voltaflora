import { count } from "./rhythm";

// Offsets are fractions of a subdivision. Each pair returns to the beat.
// The unfinished pair in an odd meter stays straight.
export const feels: Record<string, { step: number; weights: number[] }> = {
  "16th swing": { step: 1, weights: [1] },
  "8th swing": { step: 2, weights: [1] },
  "32nd swing": { step: 0.5, weights: [1] },
  Lilt: { step: 1, weights: [0.35, 1] },
  Broken: { step: 1, weights: [1, -0.35, 0.55, 1] },
  Push: { step: 1, weights: [-0.65] },
};
export const defaultFeel = "16th swing";
export function checkSwing(s: { amount: number; feel: string } | null) {
  if (
    s != null &&
    (!Object.hasOwn(feels, s.feel) || !Number.isFinite(s.amount) || s.amount < 0 || s.amount > 100)
  )
    throw Error("Invalid swing");
}
// Both transforms use sixteenth-note positions. The sample clock remains
// uniform, so tempo-synced delays, oscillator pitch and bar length stay fixed.
export function groove(g: any) {
  const s = g.swing;
  if (!s?.amount) return null;
  checkSwing(s);
  const len = count(g),
    { step, weights } = feels[s.feel],
    pair = 2 * step;
  const shifts = weights.map((w) => 1 + (w * s.amount) / 300);
  const map = (time: number, inverse: boolean) => {
    const local = time % len,
      i = Math.floor(local / pair);
    if ((i + 1) * pair > len) return time;
    const x = (local - i * pair) / step,
      v = shifts[i % shifts.length];
    const y = inverse
      ? x < v
        ? x / v
        : 1 + (x - v) / (2 - v)
      : x < 1
        ? x * v
        : v + (x - 1) * (2 - v);
    return time + (y - x) * step;
  };
  return { time: (t: number) => map(t, false), position: (t: number) => map(t, true) };
}
