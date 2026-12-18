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
