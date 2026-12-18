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
interface FilterCache {
  cutoff: number;
  cv: number;
  amount: number;
  target: number;
  svfCut: number;
  svfG: number;
  ladderCut: number;
  ladderG: number;
  ladderG4: number;
  bias: number;
  biasTanh: number;
}

interface FilterAuxFlags {
  high: boolean;
  band: boolean;
  notch: boolean;
  outHigh?: { v: number; tapped?: boolean };
  outBand?: { v: number; tapped?: boolean };
  outNotch?: { v: number; tapped?: boolean };
}

function createFilterCache(): FilterCache {
  return {
    cutoff: NaN,
    cv: NaN,
    amount: NaN,
    target: 0,
    svfCut: NaN,
    svfG: 0,
    ladderCut: NaN,
    ladderG: 0,
    ladderG4: 0,
    bias: NaN,
    biasTanh: 0,
  };
}

function stepFilterCutoff(
  state: Record<string, number>,
  cutoff: number,
  cv: number,
  amount: number,
  slew: number,
  sr: number,
  cache: FilterCache
): number {
  if (cutoff !== cache.cutoff || cv !== cache.cv || amount !== cache.amount) {
    cache.cutoff = cutoff;
    cache.cv = cv;
    cache.amount = amount;
    const factor = cv === 0 || amount === 0 ? 1 : 2 ** (cv * 5 * amount);
    cache.target = clamp(cutoff * factor, 20, sr * 0.43);
  }
  state.cut += slew * (cache.target - state.cut);
  return state.cut;
}

function saturateFilterInput(
  input: number,
  drive: number,
  bias: number,
  cache: FilterCache
): number {
  if (!drive && !bias) return input;
  if (bias !== cache.bias) {
    cache.bias = bias;
    cache.biasTanh = Math.tanh(bias);
  }
  const gain = 1 + 8 * drive * drive;
  return (Math.tanh(gain * input + bias) - cache.biasTanh) * (1 + 0.45 * drive);
}

function runLadderStages(
  stages: Float64Array,
  input: number,
  G: number,
  G4: number,
  res: number
): number {
  const tail = (1 - G) * (((stages[0] * G + stages[1]) * G + stages[2]) * G + stages[3]);
  let v = Math.tanh((input - res * tail) / (1 + res * G4));
  for (let i = 0; i < 4; i++) {
    const delta = G * (v - stages[i]);
    v = stages[i] + delta;
    stages[i] = v + delta;
    if (i < 3) v = Math.tanh(v);
  }
  return v;
}

function evalLadderMode(
  stages: Float64Array,
  x: number,
  prev: number,
  cut: number,
  resParam: number,
  sr: number,
  cache: FilterCache
): number {
  if (cut !== cache.ladderCut) {
    cache.ladderCut = cut;
    const k = Math.tan((Math.PI * 0.5 * cut) / sr);
    const G = k / (1 + k);
    cache.ladderG = G;
    cache.ladderG4 = G ** 4;
  }
  const G = cache.ladderG;
  const G4 = cache.ladderG4;
  const res = 3.98 * resParam;
  const mid = runLadderStages(stages, (x + prev) * 0.5, G, G4, res);
  return (mid + runLadderStages(stages, x, G, G4, res)) * (0.5 + 0.31 * res);
}

function collectGeneratorSources(
  used: Set<string>,
  list: Array<Record<string, unknown> | undefined>
): void {
  for (const gen of list) {
    if (!gen) continue;
    for (const src of Object.values(gen)) {
      if (typeof src === "string") used.add(src);
    }
  }
}

function collectGraphSources(g: KernelContext["host"]["g"]): Set<string> | null {
  if (!g || !Array.isArray(g.wires)) return null;
  const used = new Set<string>();
  for (const [src] of g.wires) used.add(src);
  for (const m of g.mods ?? []) {
    used.add(m.src);
    if (m.via) used.add(m.via);
  }
  collectGeneratorSources(used, [g.generator, ...(g.generators ?? [])]);
  return used;
}

function usedFilterAux(host: KernelContext["host"], nodeId: string) {
  const used = collectGraphSources(host?.g);
  if (!used) return { high: true, band: true, notch: true };
  return {
    high: used.has(nodeId + ".High"),
    band: used.has(nodeId + ".Band"),
    notch: used.has(nodeId + ".Notch"),
  };
}

export function filterCell(state: any, p: any, sr: number, aux?: FilterAuxFlags) {
  const stages: Float64Array = (state.ladder ??= new Float64Array(4));
  const slew = 1 - Math.exp(-480 / sr);
  const cache = createFilterCache();
  state.cut ??= p.Cutoff;
  state.prev ??= 0;
  state.ic1 ??= 0;
  state.ic2 ??= 0;
  return (input: any, cv = 0) => {
    const cut = stepFilterCutoff(state, p.Cutoff, cv, p.Amount ?? 0, slew, sr, cache);
    const x = saturateFilterInput(input, p.Drive ?? 0, (p.Bias ?? 0) * 0.65, cache);
    const mode = p.Mode;
    const needHigh = Boolean(mode === 2 || aux?.high || aux?.outHigh?.tapped);
    const needBand = Boolean(mode === 1 || aux?.band || aux?.outBand?.tapped);
    const needNotch = Boolean(mode === 3 || aux?.notch || aux?.outNotch?.tapped);
    if (mode === 5 && !needHigh && !needBand && !needNotch) {
      const out = evalLadderMode(stages, x, state.prev, cut, p.Res, sr, cache);
      state.prev = x;
      return out;
    }
    if (cut !== cache.svfCut) {
      cache.svfCut = cut;
      cache.svfG = Math.tan((Math.PI * cut) / sr);
    }
    const g = cache.svfG,
      q = 2 - 1.94 * p.Res;
    const a = (state.ic1 + g * (x - state.ic2)) / (1 + g * (g + q)),
      b = state.ic2 + g * a;
    state.ic1 = 2 * a - state.ic1;
    state.ic2 = 2 * b - state.ic2;
    const hi = x - q * a - b;
    if (needHigh) state.high = Math.tanh(hi);
    if (needBand) state.band = Math.tanh(a);
    if (needNotch) state.notch = Math.tanh(hi + b);
    let out: number;
    switch (mode) {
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
      case 5:
        out = evalLadderMode(stages, x, state.prev, cut, p.Res, sr, cache);
        break;
      default:
        out = Math.tanh(b);
    }
    state.prev = x;
    return out;
  };
}
export function monoFilter({ s, p, sr, o, r, n, host }: KernelContext) {
  const flags = usedFilterAux(host, n.id);
  const aux: FilterAuxFlags = {
    ...flags,
    outHigh: o.High,
    outBand: o.Band,
    outNotch: o.Notch,
  };
  const process = filterCell(s, p, sr, aux);
  return () => {
    o.Out.v = process(r.In.v, r.CV.v);
    if (aux.high || o.High.tapped) o.High.v = s.high;
    if (aux.band || o.Band.tapped) o.Band.v = s.band;
    if (aux.notch || o.Notch.tapped) o.Notch.v = s.notch;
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
  let tapeAge = NaN,
    tapeA = 0,
    bbdAge = NaN,
    bbdLag = NaN,
    bbdStep = 0,
    bbdK = 0;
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
        if (age !== tapeAge) {
          tapeAge = age;
          tapeA = 1 - Math.exp((-tau * (15500 - 13200 * age)) / sr);
        }
        s.low += tapeA * (v - s.low);
        const gain = 1 + 2.8 * age;
        return Math.tanh(s.low * gain) / gain;
      }
      // A longer bucket transfer means a slower clock and more loss at
      // high frequencies. Filter on both sides of the sample-and-hold.
      if (age !== bbdAge || lag !== bbdLag) {
        bbdAge = age;
        bbdLag = lag;
        const clock = Math.min(sr, ((4096 - 3072 * age) * sr) / Math.max(1, lag));
        bbdK = 1 - Math.exp((-tau * Math.min(15000, 0.35 * clock)) / sr);
        bbdStep = clock / sr;
      }
      s.low += bbdK * (v - s.low);
      s.clock += bbdStep;
      if (s.clock >= 1) {
        s.clock--;
        s.held = Math.tanh((1 + age) * s.low) / (1 + age);
      }
      s.smooth += bbdK * (s.held - s.smooth);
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
