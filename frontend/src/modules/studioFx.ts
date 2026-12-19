import {
  allocateDynamicSlabId,
  releaseDynamicSlab,
  updateDynamicSlab,
} from "../audio/slabRegistry";
import {
  allocDelayRing,
  emitBiquad,
  emitDelayRead,
  emitDelayWrite,
  emitFftConvolver,
  emitHilbertBranch,
} from "../engine/dsp/solvers";
import type { DspTemplateTag, Expr, ModuleTraceContext, StateBuffer } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { synthStereoConvolverIr } from "./convolverIr";
import { portScalar, portStereo } from "./dspHelpers";
import {
  CYAN,
  PINK,
  TAU,
  type FxPlotContext,
  biquadMagDb,
  createBiquad,
  makeStereoFx,
  setBiquadHighpass,
  setBiquadPeak,
  setBiquadShelf,
  traceBiquadHighpassCoeffs,
  traceBiquadPeakCoeffs,
  traceBiquadShelfCoeffs,
  traceTickBiquadCoeffs,
} from "./fxShared";

const convolverNodeSlabs = new WeakMap<object, number>();
const convolverSlabCleanup =
  typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<number>((slabId) => releaseDynamicSlab(slabId))
    : null;

function getOrAllocConvolverSlab(node: object): number {
  const existing = convolverNodeSlabs.get(node);
  if (existing !== undefined) return existing;
  const id = allocateDynamicSlabId();
  convolverNodeSlabs.set(node, id);
  convolverSlabCleanup?.register(node, id);
  return id;
}

function traceConvolverWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, n, sr } = ctx;
  const ringL = allocDelayRing(ctx, "cnvPreL", 0.16);
  const ringR = allocDelayRing(ctx, "cnvPreR", 0.16);
  const slabId = getOrAllocConvolverSlab(n);
  const convIdx = ctx.allocConvolver("ir");

  const spaceSlot = p.Space.paramSlot;
  const sizeSlot = p.Size.paramSlot;
  const dampSlot = p.Damp.paramSlot;
  const initSpace = Math.round(clamp(Number(n.p?.Space ?? 3), 0, 5));
  const initSize = clamp(Number(n.p?.Size ?? 0.58), 0, 1);
  const initDamp = clamp(Number(n.p?.Damp ?? 0.38), 0, 1);
  updateDynamicSlab(slabId, synthStereoConvolverIr(initSpace, initSize, initDamp, sr));

  let lastSpace = initSpace;
  let lastSize = initSize;
  let lastDamp = initDamp;
  let cooldown = 0;
  ctx.onBeforeBlock(({ kernel, sr: blockSr, frames }) => {
    const actual = kernel.actualParamsView();
    const sp = Math.round(clamp(actual[spaceSlot] ?? lastSpace, 0, 5));
    const sz = clamp(actual[sizeSlot] ?? lastSize, 0, 1);
    const dm = clamp(actual[dampSlot] ?? lastDamp, 0, 1);
    const dirty =
      sp !== lastSpace || Math.abs(sz - lastSize) > 0.015 || Math.abs(dm - lastDamp) > 0.015;
    if (dirty && cooldown <= 0) {
      lastSpace = sp;
      lastSize = sz;
      lastDamp = dm;
      updateDynamicSlab(slabId, synthStereoConvolverIr(sp, sz, dm, blockSr));
      cooldown = Math.round(blockSr * 0.06);
    } else if (cooldown > 0) {
      cooldown = Math.max(0, cooldown - frames);
    }
  });

  emitDelayWrite(ctx, ringL, inL);
  emitDelayWrite(ctx, ringR, inR);
  const lag = dsp`max(1, (${p.Pre} * ${sr}) / 1000) + 1`;
  const dl = emitDelayRead(ctx, ringL, lag);
  const dr = emitDelayRead(ctx, ringR, lag);
  const slabIdExpr = ctx.builder.constExpr(slabId, false);
  const conv = emitFftConvolver(ctx, convIdx, slabIdExpr, dl, dr);
  return { l: conv.outL, r: conv.outR };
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

function traceCompressorWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr, connected } = ctx;
  const envDbSt = ctx.state("cmpEnvDb", -80, null);
  const grDbSt = ctx.state("grDb", 0);

  let detPeak: Expr;
  if (connected.Side) {
    const side = portStereo(ctx, r.Side);
    detPeak = dsp`max(max(abs(${side.l}), abs(${side.r})), 1e-5)`;
  } else {
    detPeak = dsp`max(max(abs(${inL}), abs(${inR})), 1e-5)`;
  }

  const inDb = dsp`20 * log10(${detPeak})`;
  const atk = dsp`1 - exp(-1 / max(1, ${sr * 0.001} * ${p.Attack}))`;
  const rel = dsp`1 - exp(-1 / max(1, ${sr * 0.001} * ${p.Release}))`;
  const prevEnv = envDbSt.read();
  const envDb = dsp`${prevEnv} + (${inDb} - ${prevEnv}) * (${inDb} > ${prevEnv} ? ${atk} : ${rel})`;
  envDbSt.write(envDb);

  const over = dsp`${envDb} - ${p.Thresh}`;
  const slope = dsp`1 - 1 / ${p.Ratio}`;
  const k = dsp`${over} + 2`;
  const softGr = dsp`(${slope} * ${k} * ${k}) / 8`;
  const grDb = dsp`${over} > 2 ? ${over} * ${slope} : (${over} > -2 ? ${softGr} : 0)`;
  grDbSt.write(grDb);

  const gain = dsp`pow(10, (${p.Makeup} - ${grDb}) / 20)`;
  return {
    l: dsp`tanh(${inL} * ${gain} * 0.75) / 0.75`,
    r: dsp`tanh(${inR} * ${gain} * 0.75) / 0.75`,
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

function traceEqWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const hpfCf = traceTickBiquadCoeffs(ctx, "eqHpf", [p.HPF], () =>
    traceBiquadHighpassCoeffs(dsp, sr, p.HPF, 0.707)
  );
  const lowCf = traceTickBiquadCoeffs(ctx, "eqLow", [p.Low], () =>
    traceBiquadShelfCoeffs(dsp, sr, 115, p.Low, false)
  );
  const midCf = traceTickBiquadCoeffs(ctx, "eqMid", [p.Freq, p.Q, p.Mid], () =>
    traceBiquadPeakCoeffs(dsp, sr, p.Freq, p.Q, p.Mid)
  );
  const highCf = traceTickBiquadCoeffs(ctx, "eqHigh", [p.High], () =>
    traceBiquadShelfCoeffs(dsp, sr, 4800, p.High, true)
  );

  const runSide = (side: "L" | "R", x: Expr): Expr => {
    const hp = emitBiquad(ctx, `eqHpf${side}`, x, hpfCf);
    let y: Expr = dsp`${p.HPF} > 22 ? ${hp} : ${x}`;
    y = emitBiquad(ctx, `eqLow${side}`, y, lowCf);
    y = emitBiquad(ctx, `eqMid${side}`, y, midCf);
    return emitBiquad(ctx, `eqHigh${side}`, y, highCf);
  };
  return { l: runSide("L", inL), r: runSide("R", inR) };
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

function traceSampleGrain(
  ctx: ModuleTraceContext,
  dsp: DspTemplateTag,
  ring: { buf: StateBuffer; cap: number },
  phase: Expr,
  grain: number
): Expr {
  const p2 = dsp`(${phase} + 0.5) % 1`;
  const w1 = dsp`0.5 - 0.5 * cosTurns(${phase})`;
  const w2 = dsp`0.5 - 0.5 * cosTurns(${p2})`;
  const t1 = emitDelayRead(ctx, ring, dsp`5 + ${phase} * ${grain}`);
  const t2 = emitDelayRead(ctx, ring, dsp`5 + ${p2} * ${grain}`);
  return dsp`${t1} * ${w1} + ${t2} * ${w2}`;
}

function tracePitchShiftWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const ringL = allocDelayRing(ctx, "psL", 0.16);
  const ringR = allocDelayRing(ctx, "psR", 0.16);
  const grain = Math.round(sr * 0.055);
  const phMainSt = ctx.state("psPhM", 0, null);
  const phSubSt = ctx.state("psPhS", 0, null);
  const prevLSt = ctx.state("psPrL", 0, null);
  const prevRSt = ctx.state("psPrR", 0, null);

  emitDelayWrite(ctx, ringL, dsp`tanh(${inL} + ${prevLSt.read()} * ${p.Feedback})`);
  emitDelayWrite(ctx, ringR, dsp`tanh(${inR} + ${prevRSt.read()} * ${p.Feedback})`);

  const ratio = dsp`exp2((${p.Semi} + ${p.Fine} / 100) / 12)`;
  const phMain = dsp`(${phMainSt.read()} + (1 - ${ratio}) / ${grain}) % 1`;
  const phSub = dsp`(${phSubSt.read()} + ${0.5 / grain}) % 1`;
  phMainSt.write(phMain);
  phSubSt.write(phSub);

  const mainL = traceSampleGrain(ctx, dsp, ringL, phMain, grain);
  const mainR = traceSampleGrain(ctx, dsp, ringR, phMain, grain);
  const subL = traceSampleGrain(ctx, dsp, ringL, phSub, grain);
  const subR = traceSampleGrain(ctx, dsp, ringR, phSub, grain);
  const wetL = dsp`${mainL} + (${p.Sub} > 0 ? ${subL} * ${p.Sub} : 0)`;
  const wetR = dsp`${mainR} + (${p.Sub} > 0 ? ${subR} * ${p.Sub} : 0)`;
  prevLSt.write(wetL);
  prevRSt.write(wetR);
  return { l: wetL, r: wetR };
}

function pitchPlot({ p, c, h, line }: FxPlotContext): void {
  const ratio = 2 ** ((p.Semi + p.Fine / 100) / 12);
  line((x: number) => 0.5 - 0.3 * Math.sin(x * TAU * clamp(ratio, 0.25, 4)), "#cfa8ff", 1.7);
  c.font = "11px monospace";
  c.fillStyle = "#eadbff";
  const sign = p.Semi > 0 ? "+" : "";
  c.fillText(`${sign}${Math.round(p.Semi)} st  Sub ${Math.round(p.Sub * 100)}%`, 9, h - 7);
}

function traceRingModWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr, connected } = ctx;
  const phSt = ctx.state("rmPh", 0, null);
  const zPrevL = ctx.state("rmZL", 0, null);
  const zPrevR = ctx.state("rmZR", 0, null);

  const ph = phSt.read();
  const cos = dsp`cosTurns(${ph})`;
  const sin = dsp`sinTurns(${ph})`;
  phSt.write(dsp`(${ph} + ${p.Freq} / ${sr}) % 1`);

  const car = connected.Carrier ? portScalar(r.Carrier) : sin;
  const ringL = dsp`${inL} * ${car}`;
  const ringR = dsp`${inR} * ${car}`;

  const iL = emitHilbertBranch(ctx, "rmHLA", 0, inL);
  const qL = zPrevL.read();
  zPrevL.write(emitHilbertBranch(ctx, "rmHLB", 1, inL));

  const iR = emitHilbertBranch(ctx, "rmHRA", 0, inR);
  const qR = zPrevR.read();
  zPrevR.write(emitHilbertBranch(ctx, "rmHRB", 1, inR));

  const upL = dsp`${iL} * ${cos} - ${qL} * ${sin}`;
  const dnL = dsp`${iL} * ${cos} + ${qL} * ${sin}`;
  const upR = dsp`${iR} * ${cos} - ${qR} * ${sin}`;
  const dnR = dsp`${iR} * ${cos} + ${qR} * ${sin}`;

  const ssbL = dsp`${p.Mode} > 1.5 ? (${p.Mode} < 2.5 ? ${dnL} : ${upL}) : ${upL}`;
  const ssbR = dsp`${p.Mode} < 1.5 ? ${upR} : ${dnR}`;
  const isRing = dsp`${p.Mode} < 0.5 ? 1 : 0`;
  return {
    l: dsp`${isRing} > 0.5 ? ${ringL} : ${ssbL}`,
    r: dsp`${isRing} > 0.5 ? ${ringR} : ${ssbR}`,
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
    traceWet: traceConvolverWet,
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
    traceWet: traceCompressorWet,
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
    traceWet: traceEqWet,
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
    traceWet: tracePitchShiftWet,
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
    traceWet: traceRingModWet,
  }),
};
