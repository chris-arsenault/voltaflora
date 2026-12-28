import type { Parameter } from "./model";
export const clamp = (v: number, l = 0, h = 1) => Math.max(l, Math.min(h, v));
export const actual = ([a, b, , u, int, log]: Parameter, x: number) => {
  if (u === "sendGain") return x ** 3;
  if (u === "fader") return b * x ** 4;
  let y: number;
  if (log === "quad") y = a + (b - a) * x * x;
  else if (log) y = a * (b / a) ** x;
  else y = a + x * (b - a);
  return int ? Math.round(y) : y;
};
export function compileActual([a, b, , u, int, log]: Parameter): (x: number) => number {
  if (u === "sendGain") return (x) => x ** 3;
  if (u === "fader") return (x) => b * x ** 4;
  if (log === "quad") {
    const span = b - a;
    return int ? (x) => Math.round(a + span * x * x) : (x) => a + span * x * x;
  }
  if (log) {
    const ratio = b / a;
    return int ? (x) => Math.round(a * ratio ** x) : (x) => a * ratio ** x;
  }
  const span = b - a;
  return int ? (x) => Math.round(a + x * span) : (x) => a + x * span;
}
export const norm = ([a, b, , u, _int, log]: Parameter, v: number) => {
  if (u === "sendGain") return Math.cbrt(v);
  if (u === "fader") return (v / b) ** 0.25;
  if (log === "quad") return Math.sqrt(Math.max(0, (v - a) / (b - a)));
  if (log) return Math.log(v / a) / Math.log(b / a);
  return (v - a) / (b - a);
};
export const roots = "C C♯ D D♯ E F F♯ G G♯ A A♯ B".split(" "),
  scales = [
    [0, 2, 4, 5, 7, 9, 11],
    [0, 2, 3, 5, 7, 8, 10],
    [0, 3, 5, 7, 10],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  ];
// A fourth-power taper gives finer resolution near unity and a true off stop.
export const faderSpec: Parameter = [0, 10 ** (6 / 20), 1, "fader"];
/** Knob position of a parameter's default value. */
export const defaultPosition = (d: Parameter) => norm(d, d[2]);
export const faderPosition = (gain: number) => clamp(norm(faderSpec, gain));
export function faderLabel(x: number) {
  if (x <= 0) return "−∞ dB";
  const db = +(20 * Math.log10(actual(faderSpec, x))).toFixed(1);
  return (db > 0 ? "+" : "") + db.toFixed(1) + " dB";
}
