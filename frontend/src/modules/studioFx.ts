import type { KernelContext, ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { createStereoConvolver } from "./convolverIr";
import {
  CYAN,
  PINK,
  TAU,
  type FxPlotContext,
  biquadMagDb,
  createBiquad,
  makeDelayLine,
  makeStereoFx,
  readDelayLinear,
  runBiquad,
  setBiquadHighpass,
  setBiquadPeak,
  setBiquadShelf,
} from "./fxShared";

function buildConvolver(ctx: KernelContext, wet: { l: number; r: number }) {
  const { p, sr } = ctx;
  const engine = createStereoConvolver(sr);
  const preL = makeDelayLine(sr, 0.16);
  const preR = makeDelayLine(sr, 0.16);
  const convOut = { l: 0, r: 0 };
  let prePos = 0;
  let lastSpace = -1;
  let lastSize = -1;
  let lastDamp = -1;
  let regenCooldown = 0;

  return (l: number, r: number) => {
    const dirty =
      p.Space !== lastSpace ||
      Math.abs(p.Size - lastSize) > 0.015 ||
      Math.abs(p.Damp - lastDamp) > 0.015;
    if (dirty && regenCooldown <= 0) {
      lastSpace = p.Space;
      lastSize = p.Size;
      lastDamp = p.Damp;
      engine.configure(p.Space, p.Size, p.Damp);
      regenCooldown = Math.round(sr * 0.06);
    } else if (regenCooldown > 0) {
      regenCooldown--;
    }
    preL[prePos] = l;
    preR[prePos] = r;
    const lag = Math.max(1, (p.Pre * sr) / 1000);
    const dl = readDelayLinear(preL, prePos, lag);
    const dr = readDelayLinear(preR, prePos, lag);
    prePos = prePos + 1 === preL.length ? 0 : prePos + 1;
    engine.process(dl, dr, convOut);
    wet.l = convOut.l;
    wet.r = convOut.r;
  };
}

function convolverEnv(space: number, size: number, t: number): number {
  if (space === 5) return t < 0.62 ? 0.9 : 0.04;
  return Math.exp((-4.8 * t) / (0.35 + size));
}

function convolverPlot({ p, c, w, h }: FxPlotContext): void {
  const space = p.Space;
  for (let i = 0; i < 84; i++) {
    const t = i / 84;
    const lv = convolverEnv(space, p.Size, t) * (0.4 + 0.6 * Math.sin(i * 47 + space * 7) ** 2);
    c.fillStyle = i % 2 ? PINK : CYAN;
    c.fillRect(w * (p.Pre / 600 + 0.84 * t), h * (0.5 - (i % 2 ? lv * 0.4 : 0)), 1.8, h * 0.4 * lv);
  }
  c.font = "11px monospace";
  c.fillStyle = "#d9f6f0";
  const label = ["Spring", "Plate", "Room", "Hall", "Cathedral", "Gated"][space] ?? "Hall";
  c.fillText(`${label}  Size ${Math.round(p.Size * 100)}%`, 9, h - 7);
}

function detectorPeak(
  hasSide: boolean,
  sideStereo: boolean,
  sideIn: { v: number; l?: number; r?: number } | undefined,
  l: number,
  r: number
): number {
  if (!hasSide || !sideIn) return Math.max(Math.abs(l), Math.abs(r), 1e-5);
  const sl = sideStereo ? (sideIn.l ?? 0) : sideIn.v;
  const srVal = sideStereo ? (sideIn.r ?? 0) : sideIn.v;
  return Math.max(Math.abs(sl), Math.abs(srVal), 1e-5);
}

function buildCompressor(ctx: KernelContext, wet: { l: number; r: number }) {
  const { r: inputs, p, s, sr } = ctx;
  const sideIn = inputs.Side;
  const hasSide = Boolean(sideIn?.contract);
  const sideStereo = sideIn?.contract?.domain === "stereo";
  let envDb = -80;

  return (l: number, r: number) => {
    const inDb = 20 * Math.log10(detectorPeak(hasSide, sideStereo, sideIn, l, r));
    const atk = 1 - Math.exp(-1 / Math.max(1, sr * p.Attack * 0.001));
    const rel = 1 - Math.exp(-1 / Math.max(1, sr * p.Release * 0.001));
    envDb += (inDb - envDb) * (inDb > envDb ? atk : rel);
    const over = envDb - p.Thresh;
    const knee = 4;
    let grDb = 0;
    if (over > knee * 0.5) {
      grDb = over * (1 - 1 / p.Ratio);
    } else if (over > -knee * 0.5) {
      const k = over + knee * 0.5;
      grDb = ((1 - 1 / p.Ratio) * k * k) / (2 * knee);
    }
    s.grDb = grDb;
    const gain = 10 ** ((p.Makeup - grDb) / 20);
    wet.l = Math.tanh(l * gain * 0.75) / 0.75;
    wet.r = Math.tanh(r * gain * 0.75) / 0.75;
  };
}

function compressorPlot({ p, c, w, h, line, live }: FxPlotContext): void {
  const th = (p.Thresh + 48) / 48;
  line(
    (x: number) => {
      const out = x <= th ? x : th + (x - th) / p.Ratio;
      return clamp(0.9 - 0.78 * out, 0.08, 0.92);
    },
    "#8fe8b9",
    1.8
  );
  const liveGr = typeof live?.grDb === "number" ? live.grDb : 0;
  const gr = clamp(liveGr / 24, 0, 1);
  if (gr > 0.01) {
    c.fillStyle = "#ff9678";
    c.fillRect(w - 14, h * 0.1, 7, h * 0.78 * gr);
  }
  c.font = "11px monospace";
  c.fillStyle = "#d2f7e4";
  const grText = live ? `  GR -${liveGr.toFixed(1)} dB` : "";
  c.fillText(`${Math.round(p.Thresh)} dB  ${p.Ratio.toFixed(1)}:1${grText}`, 9, h - 7);
}

function buildEq(ctx: KernelContext, wet: { l: number; r: number }) {
  const { p, sr } = ctx;
  const pair = Array.from({ length: 2 }, () => ({
    hpf: createBiquad(),
    low: createBiquad(),
    mid: createBiquad(),
    high: createBiquad(),
  }));
  let sig = "";

  return (l: number, r: number) => {
    const next = `${p.HPF.toFixed(1)}|${p.Low.toFixed(2)}|${p.Mid.toFixed(2)}|${p.Freq.toFixed(1)}|${p.Q.toFixed(2)}|${p.High.toFixed(2)}`;
    if (next !== sig) {
      sig = next;
      for (const ch of pair) {
        setBiquadHighpass(ch.hpf, p.HPF, 0.707, sr);
        setBiquadShelf(ch.low, 115, p.Low, false, sr);
        setBiquadPeak(ch.mid, p.Freq, p.Q, p.Mid, sr);
        setBiquadShelf(ch.high, 4800, p.High, true, sr);
      }
    }
    const vals = [l, r];
    for (let i = 0; i < 2; i++) {
      let y = vals[i];
      if (p.HPF > 22) y = runBiquad(pair[i].hpf, y);
      y = runBiquad(pair[i].low, y);
      y = runBiquad(pair[i].mid, y);
      vals[i] = runBiquad(pair[i].high, y);
    }
    wet.l = vals[0];
    wet.r = vals[1];
  };
}

function eqPlot({ p, c, h, line }: FxPlotContext): void {
  const sr = 48000;
  const hpf = createBiquad();
  const low = createBiquad();
  const mid = createBiquad();
  const high = createBiquad();
  setBiquadHighpass(hpf, p.HPF, 0.707, sr);
  setBiquadShelf(low, 115, p.Low, false, sr);
  setBiquadPeak(mid, p.Freq, p.Q, p.Mid, sr);
  setBiquadShelf(high, 4800, p.High, true, sr);
  line(
    (x: number) => {
      const hz = 25 * 720 ** x;
      const db =
        (p.HPF > 22 ? biquadMagDb(hpf, hz, sr) : 0) +
        biquadMagDb(low, hz, sr) +
        biquadMagDb(mid, hz, sr) +
        biquadMagDb(high, hz, sr);
      return clamp(0.5 - db / 36, 0.06, 0.94);
    },
    "#93d8ff",
    1.8,
    true
  );
  c.font = "11px monospace";
  c.fillStyle = "#d4f0ff";
  c.fillText(
    `Mid ${Math.round(p.Freq)} Hz  ${p.Mid >= 0 ? "+" : ""}${p.Mid.toFixed(1)} dB`,
    9,
    h - 7
  );
}

function buildPitchShift(ctx: KernelContext, wet: { l: number; r: number }) {
  const { p, sr } = ctx;
  const lineL = makeDelayLine(sr, 0.16);
  const lineR = makeDelayLine(sr, 0.16);
  const grain = Math.round(sr * 0.055);
  let pos = 0;
  let phMain = 0;
  let phSub = 0;
  let prevL = 0;
  let prevR = 0;

  function sampleGrain(line: Float32Array, phase: number): number {
    const p2 = phase + 0.5 >= 1 ? phase - 0.5 : phase + 0.5;
    const w1 = 0.5 - 0.5 * Math.cos(TAU * phase);
    const w2 = 0.5 - 0.5 * Math.cos(TAU * p2);
    return (
      readDelayLinear(line, pos, 4 + phase * grain) * w1 +
      readDelayLinear(line, pos, 4 + p2 * grain) * w2
    );
  }

  return (l: number, r: number) => {
    lineL[pos] = Math.tanh(l + prevL * p.Feedback);
    lineR[pos] = Math.tanh(r + prevR * p.Feedback);
    const ratio = 2 ** ((p.Semi + p.Fine / 100) / 12);
    phMain = (phMain + (1 - ratio) / grain + 1) % 1;
    phSub = (phSub + 0.5 / grain + 1) % 1;
    const subL = p.Sub > 0 ? sampleGrain(lineL, phSub) : 0;
    const subR = p.Sub > 0 ? sampleGrain(lineR, phSub) : 0;
    wet.l = sampleGrain(lineL, phMain) + subL * p.Sub;
    wet.r = sampleGrain(lineR, phMain) + subR * p.Sub;
    prevL = wet.l;
    prevR = wet.r;
    pos = pos + 1 === lineL.length ? 0 : pos + 1;
  };
}

function pitchPlot({ p, c, h, line }: FxPlotContext): void {
  const ratio = 2 ** ((p.Semi + p.Fine / 100) / 12);
  line((x: number) => 0.5 - 0.3 * Math.sin(x * TAU * clamp(ratio, 0.25, 4)), "#cfa8ff", 1.7);
  c.font = "11px monospace";
  c.fillStyle = "#eadbff";
  const sign = p.Semi > 0 ? "+" : "";
  c.fillText(`${sign}${Math.round(p.Semi)} st  Sub ${Math.round(p.Sub * 100)}%`, 9, h - 7);
}

const HILB_A = [0.6923878, 0.9360654322959, 0.988229522686, 0.9987488452737];
const HILB_B = [0.4021921162426, 0.856171088242, 0.9722909545651, 0.9952884791278];

interface HilbertChannel {
  xA: Float64Array;
  yA: Float64Array;
  xB: Float64Array;
  yB: Float64Array;
  zPrev: number;
}

function createHilbert(): HilbertChannel {
  const f = () => new Float64Array(8);
  return { xA: f(), yA: f(), xB: f(), yB: f(), zPrev: 0 };
}

function runAllpassChain(
  xBuf: Float64Array,
  yBuf: Float64Array,
  coeffs: number[],
  input: number
): number {
  let x = input;
  for (let i = 0; i < 4; i++) {
    const a = coeffs[i];
    const idx = i * 2;
    const y = a * (x + yBuf[idx + 1]) - xBuf[idx + 1];
    xBuf[idx + 1] = xBuf[idx];
    xBuf[idx] = x;
    yBuf[idx + 1] = yBuf[idx];
    yBuf[idx] = y;
    x = y;
  }
  return x;
}

function buildRingMod(ctx: KernelContext, wet: { l: number; r: number }) {
  const { r: inputs, p, sr } = ctx;
  const extCarrier = inputs.Carrier;
  const hasExt = Boolean(extCarrier?.contract);
  const hilbL = createHilbert();
  const hilbR = createHilbert();
  let phase = 0;

  return (l: number, r: number) => {
    const cos = Math.cos(phase);
    const sin = Math.sin(phase);
    phase = (phase + (TAU * p.Freq) / sr) % TAU;
    if (p.Mode === 0) {
      const car = hasExt ? extCarrier.v : sin;
      wet.l = l * car;
      wet.r = r * car;
      return;
    }
    const iL = runAllpassChain(hilbL.xA, hilbL.yA, HILB_A, l);
    const qL = hilbL.zPrev;
    hilbL.zPrev = runAllpassChain(hilbL.xB, hilbL.yB, HILB_B, l);
    const iR = runAllpassChain(hilbR.xA, hilbR.yA, HILB_A, r);
    const qR = hilbR.zPrev;
    hilbR.zPrev = runAllpassChain(hilbR.xB, hilbR.yB, HILB_B, r);
    const upL = iL * cos - qL * sin;
    const dnL = iL * cos + qL * sin;
    const upR = iR * cos - qR * sin;
    const dnR = iR * cos + qR * sin;
    wet.l = p.Mode === 2 ? dnL : upL;
    wet.r = p.Mode === 1 ? upR : dnR;
  };
}

function ringPlot({ p, c, h, line }: FxPlotContext): void {
  const cycles = clamp(Math.log2(p.Freq / 2 + 1), 1, 10);
  line(
    (x: number) => 0.5 - 0.34 * Math.sin(x * TAU * 2) * Math.sin(x * TAU * cycles),
    "#ff9ec4",
    1.7
  );
  c.font = "11px monospace";
  c.fillStyle = "#ffd6e6";
  const label = ["Ring", "Up", "Down", "Dual"][p.Mode] ?? "Ring";
  c.fillText(`${label}  ${p.Freq < 10 ? p.Freq.toFixed(2) : Math.round(p.Freq)} Hz`, 9, h - 7);
}

export const studioFxModules: Record<string, ModuleDefinition> = {
  convolver: makeStereoFx({
    name: "Convolution",
    color: "#8ce8d0",
    description:
      "Partitioned FFT stereo convolution reverb with physical procedural impulse responses: Spring, Plate, Room, Hall, Cathedral, and Gated.",
    params: {
      Space: [0, 5, 3, "irSpace", 1],
      Size: [0, 1, 0.58, "%"],
      Pre: [0, 150, 14, "ms"],
      Damp: [0, 1, 0.38, "%"],
      Mix: [0, 1, 0.34, "%"],
    },
    tailGap: 0.35,
    render: convolverPlot,
    build: buildConvolver,
  }),
  compressor: makeStereoFx({
    name: "Compressor",
    color: "#8fe8b9",
    description:
      "Stereo VCA/Opto compressor and limiter with external Sidechain input, soft knee, makeup gain, and parallel Mix.",
    extraInputs: { Side: ["audio", "stereo"] },
    params: {
      Thresh: [-48, 0, -16, "dB"],
      Ratio: [1, 20, 4, "×"],
      Attack: [0.3, 120, 10, "ms", 0, "log"],
      Release: [15, 1200, 140, "ms", 0, "log"],
      Makeup: [0, 24, 3, "dB"],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.02,
    render: compressorPlot,
    build: buildCompressor,
  }),
  eq: makeStereoFx({
    name: "Parametric EQ",
    color: "#93d8ff",
    description: "Stereo high-pass filter, low shelf, sweepable Q mid bell, and high shelf.",
    params: {
      HPF: [20, 400, 20, "Hz", 0, "log"],
      Low: [-12, 12, 0, "dB"],
      Mid: [-12, 12, 0, "dB"],
      Freq: [200, 6000, 1000, "Hz", 0, "log"],
      Q: [0.4, 6, 1.2, ""],
      High: [-12, 12, 0, "dB"],
    },
    withMonoOut: true,
    tailGap: 0.01,
    render: eqPlot,
    build: buildEq,
  }),
  pitchshift: makeStereoFx({
    name: "Pitch Shifter",
    color: "#cfa8ff",
    description:
      "Dual-grain stereo pitch shifter and octaver. Add Sub for octave-down bass or raise Feedback for shimmer tails.",
    params: {
      Semi: [-24, 24, 12, "st", 1],
      Fine: [-50, 50, 0, "ct"],
      Sub: [0, 1, 0, "%"],
      Feedback: [0, 0.85, 0, "%"],
      Mix: [0, 1, 0.45, "%"],
    },
    tailGap: 0.08,
    render: pitchPlot,
    build: buildPitchShift,
  }),
  ringmod: makeStereoFx({
    name: "Ring / Freq Shift",
    color: "#ff9ec4",
    description:
      "Carrier ring modulator and Hilbert single-sideband frequency shifter (Up, Down, or Dual stereo opposite shifts).",
    extraInputs: { Carrier: ["audio", "cv"] },
    params: {
      Mode: [0, 3, 0, "ringMode", 1],
      Freq: [0.5, 4000, 120, "Hz", 0, "log"],
      Mix: [0, 1, 0.65, "%"],
    },
    withMonoOut: true,
    tailGap: 0.01,
    render: ringPlot,
    build: buildRingMod,
  }),
};
