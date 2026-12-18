import type { KernelContext } from "../engine/model";
// Lightweight analog-inspired processors. The filter uses trapezoidal
// integrators. The delay models share a fractional read head and retain
// history when the character changes.
import { clamp } from "../engine/values";
const tau = Math.PI * 2;
import { labels as acoustic } from "./bodies";
import { labels as waves } from "./harmonics";
export const labels: Record<string, string[]> = {
  ...acoustic,
  ...waves,
  filterMode: ["LP12", "BP12", "HP12", "Notch", "Peak", "Ladder"],
  echoMode: ["Clean", "Tape", "BBD"],
};
export const filterParams = {
  Cutoff: [35, 16000, 730, "Hz", 0, "log"],
  Res: [0, 1, 0.59, "%"],
  Mode: [0, 5, 0, "filterMode", 1],
  Drive: [0, 1, 0, "%"],
  Bias: [-1, 1, 0, ""],
};
export const delayParams = { Type: [0, 2, 0, "echoMode", 1], Age: [0, 1, 0.42, "%"] };
export const filterDescription =
  "Select low, band, high, notch, peak or four-pole ladder on Out. Drive adds saturation. Bias shifts its symmetry. CV spans five octaves.";
export function filterCell(state: any, p: any, sr: number) {
  const stages = (state.ladder ??= new Float64Array(4));
  const slew = 1 - Math.exp(-480 / sr);
  state.cut ??= p.Cutoff;
  state.prev ??= 0;
  state.ic1 ??= 0;
  state.ic2 ??= 0;
  // Two substeps and a delay-free linear feedback estimate keep the
  // resonant ladder controllable near the top of the cutoff range.
  function ladder(input: any, G: any, res: any) {
    const tail = (1 - G) * (((stages[0] * G + stages[1]) * G + stages[2]) * G + stages[3]);
    let v = Math.tanh((input - res * tail) / (1 + res * G ** 4));
    for (let i = 0; i < 4; i++) {
      const delta = G * (v - stages[i]);
      v = stages[i] + delta;
      stages[i] = v + delta;
      if (i < 3) v = Math.tanh(v);
    }
    return v;
  }
  return (input: any, cv = 0) => {
    const cut = (state.cut +=
      slew * (clamp(p.Cutoff * 2 ** (cv * 5 * (p.Amount ?? 0)), 20, sr * 0.43) - state.cut));
    const drive = p.Drive ?? 0,
      bias = (p.Bias ?? 0) * 0.65,
      gain = 1 + 8 * drive * drive;
    const x =
      drive || bias
        ? (Math.tanh(gain * input + bias) - Math.tanh(bias)) * (1 + 0.45 * drive)
        : input;
    const g = Math.tan((Math.PI * cut) / sr),
      q = 2 - 1.94 * p.Res;
    const a = (state.ic1 + g * (x - state.ic2)) / (1 + g * (g + q)),
      b = state.ic2 + g * a;
    state.ic1 = 2 * a - state.ic1;
    state.ic2 = 2 * b - state.ic2;
    const hi = x - q * a - b;
    state.high = Math.tanh(hi);
    state.band = Math.tanh(a);
    state.notch = Math.tanh(hi + b);
    let out;
    switch (p.Mode) {
      case 1:
        out = state.band;
        break;
      case 2:
        out = state.high;
        break;
      case 3:
        out = state.notch;
        break;
      case 4:
        out = Math.tanh(b - hi);
        break;
      case 5: {
        const k = Math.tan((Math.PI * 0.5 * cut) / sr),
          G = k / (1 + k),
          res = 3.98 * p.Res;
        const mid = ladder((x + state.prev) * 0.5, G, res);
        out = (mid + ladder(x, G, res)) * (0.5 + 0.31 * res);
        break;
      }
      default:
        out = Math.tanh(b);
    }
    state.prev = x;
    return out;
  };
}
export function monoFilter({ s, p, sr, o, r }: KernelContext) {
  const process = filterCell(s, p, sr);
  return () => {
    o.Out.v = process(r.In.v, r.CV.v);
    o.High.v = s.high;
    o.Band.v = s.band;
    o.Notch.v = s.notch;
  };
}
export function stereoFilter(s: any, p: any, sr: number, host: any, out: any) {
  const left = filterCell((s.leftFilter ??= {}), p, sr),
    right = filterCell((s.rightFilter ??= {}), p, sr);
  return (l: any, r: any) => {
    out.l = left(l);
    out.r = right(r);
  };
}
export function filterPlot({ p, c, w, h, line, live }: any) {
  if (Number.isFinite(live?.cut)) p = { ...p, Cutoff: live.cut };
  // Small-signal magnitudes. The measured level depends on drive and input.
  const q = 2 - 1.94 * p.Res;
  line(
    (x: number) => {
      const ratio = (35 * (16000 / 35) ** x) / p.Cutoff,
        u = ratio ** 2;
      let level;
      if (p.Mode === 5)
        level =
          (1 + 2.46 * p.Res) / Math.hypot(1 - 6 * u + u * u + 3.98 * p.Res, 4 * ratio * (1 - u));
      else {
        const num =
          p.Mode === 1
            ? ratio
            : p.Mode === 2
              ? u
              : p.Mode === 3
                ? Math.abs(1 - u)
                : p.Mode === 4
                  ? 1 + u
                  : 1;
        level = num / Math.hypot(1 - u, q * ratio);
      }
      return clamp(0.36 - 0.36 * Math.log10(level + 1e-6), 0.06, 0.96);
    },
    "#c3a1ff",
    1.7,
    true
  );
  c.font = "11px monospace";
  c.fillStyle = "#ddd2ff";
  c.fillText(labels.filterMode[p.Mode] + "   " + Math.round(p.Cutoff) + " Hz", 9, h - 8);
}
export function delayHead(s: any, p: any, sr: number, offset = 0) {
  s.wow ??= offset;
  s.flutter ??= offset;
  s.low ??= 0;
  s.smooth ??= 0;
  s.held ??= 0;
  s.clock ??= 0;
  return {
    drift(lag: any) {
      if (p.Type !== 1) return 0;
      s.wow = (s.wow + 0.47 / sr) % 1;
      s.flutter = (s.flutter + 6.27 / sr) % 1;
      return (
        Math.min(0.018 * lag, 0.003 * sr) *
        p.Age *
        (Math.sin(tau * s.wow) + 0.12 * Math.sin(tau * s.flutter))
      );
    },
    color(v: any, lag: any) {
      if (!p.Type) return v;
      const age = p.Age;
      if (p.Type === 1) {
        const a = 1 - Math.exp((-tau * (15500 - 13200 * age)) / sr);
        s.low += a * (v - s.low);
        const gain = 1 + 2.8 * age;
        return Math.tanh(s.low * gain) / gain;
      }
      // A longer bucket transfer means a slower clock and more loss at
      // high frequencies. Filter on both sides of the sample-and-hold.
      const clock = Math.min(sr, ((4096 - 3072 * age) * sr) / Math.max(1, lag));
      const k = 1 - Math.exp((-tau * Math.min(15000, 0.35 * clock)) / sr);
      s.low += k * (v - s.low);
      s.clock += clock / sr;
      if (s.clock >= 1) {
        s.clock--;
        s.held = Math.tanh((1 + age) * s.low) / (1 + age);
      }
      s.smooth += k * (s.held - s.smooth);
      return s.smooth;
    },
  };
}
export function monoDelay({ s, p, r, o, sr }: KernelContext) {
  const line = (s.buf ??= new Float32Array(sr));
  const head = delayHead(s, p, sr);
  s.lag ??= (p.Time * sr) / 1000;
  return () => {
    s.lag += 0.002 * (p.Time * sr * 0.001 - s.lag);
    const at = (s.a + sr - s.lag - head.drift(s.lag)) % sr;
    const i = Math.floor(at),
      v = line[i] + (line[(i + 1) % sr] - line[i]) * (at - i);
    const wet = head.color(v, s.lag);
    line[s.a] = Math.tanh(r.In.v + wet * p.Feedback);
    s.a = (s.a + 1) % sr;
    o.Out.v = r.In.v + (wet - r.In.v) * p.Mix;
  };
}
