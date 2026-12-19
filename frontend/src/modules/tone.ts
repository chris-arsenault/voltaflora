import type { KernelContext, ModuleNode } from "../engine/model";
// Lightweight analog-inspired processors. The filter uses trapezoidal
// integrators. The delay models share a fractional read head and retain
// history when the character changes.
import { clamp } from "../engine/values";
import { createAnalogTracker } from "./analog";
import {
  analogPlotMeta,
  applyAnalogFilterStep,
  computeKeytrackedCv,
  createAnalogZdfCell,
} from "./analogZdf";
const tau = Math.PI * 2;
import { labels as acoustic } from "./bodies";
import { labels as waves } from "./harmonics";
import { fxLabels } from "./fxShared";
export const labels: Record<string, string[]> = {
  ...acoustic,
  ...waves,
  ...fxLabels,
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

function pickSvfMode(
  mode: number,
  state: Record<string, number>,
  stages: Float64Array,
  x: number,
  cut: number,
  res: number,
  sr: number,
  cache: FilterCache,
  b: number,
  hi: number
): number {
  if (mode === 1) return state.band;
  if (mode === 2) return state.high;
  if (mode === 3) return state.notch;
  if (mode === 4) return Math.tanh(b - hi);
  if (mode === 5) return evalLadderMode(stages, x, state.prev, cut, res, sr, cache);
  return Math.tanh(b);
}

function hasAnyAux(aux: FilterAuxFlags | undefined): boolean {
  if (!aux) return false;
  return Boolean(
    aux.high ||
    aux.band ||
    aux.notch ||
    aux.outHigh?.tapped ||
    aux.outBand?.tapped ||
    aux.outNotch?.tapped
  );
}

function evalSvfStep(
  state: Record<string, number>,
  x: number,
  cut: number,
  res: number,
  mode: number,
  sr: number,
  cache: FilterCache,
  stages: Float64Array,
  aux?: FilterAuxFlags
): number {
  if (mode === 5 && !hasAnyAux(aux)) {
    return evalLadderMode(stages, x, state.prev, cut, res, sr, cache);
  }
  if (cut !== cache.svfCut) {
    cache.svfCut = cut;
    cache.svfG = Math.tan((Math.PI * cut) / sr);
  }
  const g = cache.svfG,
    q = 2 - 1.94 * res;
  const a = (state.ic1 + g * (x - state.ic2)) / (1 + g * (g + q)),
    b = state.ic2 + g * a;
  state.ic1 = 2 * a - state.ic1;
  state.ic2 = 2 * b - state.ic2;
  const hi = x - q * a - b;
  state.high = Math.tanh(hi);
  state.band = Math.tanh(a);
  state.notch = Math.tanh(hi + b);
  return pickSvfMode(mode, state, stages, x, cut, res, sr, cache, b, hi);
}

export function filterCell(
  state: any,
  p: any,
  sr: number,
  aux?: FilterAuxFlags,
  node?: ModuleNode,
  host?: { slot?: number; copy?: number }
) {
  const stages: Float64Array = (state.ladder ??= new Float64Array(4));
  const slew = 1 - Math.exp(-480 / sr);
  const cache = createFilterCache();
  const tracker = node ? createAnalogTracker(node.id, host, sr, true) : null;
  const zdfCell = node ? createAnalogZdfCell(sr) : null;
  state.cut ??= p.Cutoff;
  state.prev ??= 0;
  state.ic1 ??= 0;
  state.ic2 ??= 0;
  return (input: any, cv = 0, pitch = 60) => {
    const cfg = tracker ? tracker.step(node?.analog) : null;
    const { effCv, effAmount } = computeKeytrackedCv(cv, p.Amount ?? 0, pitch, cfg?.track ?? 1);
    const baseCut = stepFilterCutoff(state, p.Cutoff, effCv, effAmount, slew, sr, cache);
    const x = saturateFilterInput(input, p.Drive ?? 0, (p.Bias ?? 0) * 0.65, cache);
    const analogReady = Boolean(cfg?.on && tracker && zdfCell);
    if (analogReady) {
      const cut = clamp(baseCut * tracker!.cutoffFactor(), 20, sr * 0.45);
      const res = clamp(p.Res + tracker!.resOffset(), 0, 1);
      return applyAnalogFilterStep(state, zdfCell!, x, cut, res, p.Mode, cfg!.warmth, cfg!.circuit);
    }
    const out = evalSvfStep(state, x, baseCut, p.Res, p.Mode, sr, cache, stages, aux);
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
  const process = filterCell(s, p, sr, aux, n, host);
  return () => {
    o.Out.v = process(r.In.v, r.CV.v, r.Pitch ? r.Pitch.v : 60);
    if (aux.high || o.High.tapped) o.High.v = s.high;
    if (aux.band || o.Band.tapped) o.Band.v = s.band;
    if (aux.notch || o.Notch.tapped) o.Notch.v = s.notch;
  };
}
export function stereoFilter(s: any, p: any, sr: number, host: any, out: any, n?: ModuleNode) {
  const left = filterCell((s.leftFilter ??= {}), p, sr, undefined, n, {
      slot: host?.slot ?? 0,
      copy: 0,
    }),
    right = filterCell((s.rightFilter ??= {}), p, sr, undefined, n, {
      slot: host?.slot ?? 0,
      copy: 1,
    });
  return (l: any, r: any) => {
    out.l = left(l);
    out.r = right(r);
  };
}
function svfNumerator(mode: number, ratio: number, u: number): number {
  if (mode === 1) return ratio;
  if (mode === 2) return u;
  if (mode === 3) return Math.abs(1 - u);
  if (mode === 4) return 1 + u;
  return 1;
}

export function filterPlot({ n, p, c, h, line, live }: any) {
  if (Number.isFinite(live?.cut)) p = { ...p, Cutoff: live.cut };
  const style = analogPlotMeta(n?.analog, p.Mode);
  const q = 2 - 1.94 * p.Res;
  line(
    (x: number) => {
      const ratio = (35 * (16000 / 35) ** x) / p.Cutoff,
        u = ratio ** 2;
      const level = style.fourPole
        ? (1 + 2.46 * p.Res) / Math.hypot(1 - 6 * u + u * u + 3.98 * p.Res, 4 * ratio * (1 - u))
        : svfNumerator(p.Mode, ratio, u) / Math.hypot(1 - u, q * ratio);
      return clamp(0.36 - 0.36 * Math.log10(level + 1e-6), 0.06, 0.96);
    },
    style.stroke,
    1.7,
    true
  );
  c.font = "11px monospace";
  c.fillStyle = style.text;
  c.fillText(
    style.prefix + labels.filterMode[p.Mode] + "   " + Math.round(p.Cutoff) + " Hz",
    9,
    h - 8
  );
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
