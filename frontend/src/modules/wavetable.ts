import type { DspTemplateTag, Expr, ModuleTraceContext, StateBuffer } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portScalar, traceAnalogDrift, traceShapeAnalogOsc } from "./dspHelpers";
import { type FxPlotContext, TAU } from "./fxShared";

export const WT_BANKS = ["Analog", "Vocal", "Brass", "Metallic", "Acid", "Digital"] as const;
export const WT_WARPS = ["Bend", "AsymSync", "Fold", "Stretch", "Remap"] as const;

const NUM_BANKS = WT_BANKS.length;
const NUM_FRAMES = 8;
const FRAME_SIZE = 256;
const FRAME_STRIDE = FRAME_SIZE + 1;

function normalizeFrame(buf: Float64Array, offset: number): void {
  let mean = 0;
  for (let i = 0; i < FRAME_SIZE; i++) mean += buf[offset + i];
  mean /= FRAME_SIZE;
  let peak = 1e-6;
  for (let i = 0; i < FRAME_SIZE; i++) {
    const v = buf[offset + i] - mean;
    buf[offset + i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  const scale = 0.92 / peak;
  for (let i = 0; i < FRAME_SIZE; i++) buf[offset + i] *= scale;
  buf[offset + FRAME_SIZE] = buf[offset];
}

function analogHarmonicWeight(u: number, h: number, ph: number): number {
  const sinH = Math.sin(h * ph);
  const saw = sinH / h;
  const isOdd = h % 2 === 1;
  const sq = isOdd ? saw : 0;
  const triSign = ((h - 1) / 2) % 2 === 0 ? 1 : -1;
  const tri = isOdd ? (triSign * sinH) / (h * h) : 0;
  if (u < 0.33) return tri * (1 - u * 3) + saw * (u * 3);
  if (u < 0.66) return saw * (2 - u * 3) + sq * (u * 3 - 1);
  return sq + 0.55 * saw * Math.cos(h * u * 1.4);
}

function sampleAnalogBank(u: number, ph: number): number {
  let s = 0;
  for (let h = 1; h <= 24; h++) {
    s += analogHarmonicWeight(u, h, ph) * Math.exp(-h * (0.38 - 0.32 * u));
  }
  return s;
}

function sampleVocalBank(u: number, ph: number): number {
  const f1 = 1.6 + 4.2 * Math.sin(u * Math.PI);
  const f2 = 4.5 + 10.5 * u;
  let s = Math.sin(ph) * 0.45;
  for (let h = 1; h <= 28; h++) {
    const g1 = Math.exp(-(((h - f1) / 1.8) ** 2));
    const g2 = 0.72 * Math.exp(-(((h - f2) / 2.6) ** 2));
    s += ((g1 + g2) * Math.sin(h * ph + u * h * 0.12)) / (1 + 0.08 * h);
  }
  return s;
}

function sampleBrassBank(u: number, ph: number): number {
  let s = 0;
  for (let h = 1; h <= 26; h++) {
    const env = Math.exp(-(((h - (1.8 + 6.5 * u)) / (2.2 + 4.5 * u)) ** 2)) + 0.35 / h;
    s += env * Math.sin(h * ph + 0.25 * u * Math.sin(h * 0.7));
  }
  return Math.tanh(s * (1.2 + 1.8 * u));
}

function sampleAcidBank(u: number, ph: number): number {
  const peak = 2.5 + 16 * u;
  let s = 0;
  for (let h = 1; h <= 28; h++) {
    const res = 1 + 4.5 * Math.exp(-(((h - peak) / 1.9) ** 2));
    s += (res / (1 + 0.35 * h)) * Math.sin(h * ph);
  }
  return Math.tanh(s * 0.85);
}

const BANK_SAMPLERS: ReadonlyArray<(u: number, ph: number) => number> = [
  sampleAnalogBank,
  sampleVocalBank,
  sampleBrassBank,
  (u, ph) => {
    const idx = 0.6 + 5.5 * u;
    const ratio = 2 + Math.floor(u * 4);
    return Math.sin(ph + idx * Math.sin(ratio * ph)) + 0.32 * Math.sin((ratio + 3) * ph);
  },
  sampleAcidBank,
  (u, ph) => {
    const raw =
      Math.sin(ph + 1.8 * u * Math.sin(3 * ph)) + 0.45 * Math.cos((4 + Math.round(u * 8)) * ph);
    const steps = Math.max(3, Math.round(14 - u * 10));
    return Math.round(raw * steps) / steps;
  },
];

function harmonicSample(bank: number, frame: number, ph: number): number {
  return BANK_SAMPLERS[bank](frame / (NUM_FRAMES - 1), ph);
}

const WT_DATA: Float64Array = (() => {
  const data = new Float64Array(NUM_BANKS * NUM_FRAMES * FRAME_STRIDE);
  for (let b = 0; b < NUM_BANKS; b++) {
    for (let f = 0; f < NUM_FRAMES; f++) {
      const off = (b * NUM_FRAMES + f) * FRAME_STRIDE;
      for (let i = 0; i < FRAME_SIZE; i++) {
        data[off + i] = harmonicSample(b, f, (i / FRAME_SIZE) * TAU);
      }
      normalizeFrame(data, off);
    }
  }
  return data;
})();

function readFrameSample(
  dsp: DspTemplateTag,
  tbl: StateBuffer,
  frameOffset: Expr,
  phase: Expr
): Expr {
  const pos = dsp`clamp(${phase}, 0, 0.999999) * ${FRAME_SIZE}`;
  const i0 = dsp`floor(${pos})`;
  const frac = dsp`${pos} - ${i0}`;
  const idx0 = dsp`${frameOffset} + ${i0}`;
  const v0 = tbl.readAt(idx0, 0, WT_DATA.length);
  const v1 = tbl.readAt(dsp`${idx0} + 1`, 0, WT_DATA.length);
  return dsp`lerp(${v0}, ${v1}, ${frac})`;
}

function traceWarpedPhase(
  dsp: DspTemplateTag,
  ph: Expr,
  warp: Expr,
  mode: Expr
): { phase: Expr; win: Expr } {
  const bp = dsp`0.5 - 0.44 * ${warp}`;
  const bend = dsp`${ph} < ${bp} ? (${ph} * 0.5) / ${bp} : 0.5 + ((${ph} - ${bp}) * 0.5) / (1 - ${bp})`;

  const syncMult = dsp`1 + 6 * ${warp}`;
  const asymSync = dsp`(${ph} * ${syncMult}) % 1`;
  const syncWin = dsp`1 - ${ph} * ${warp} * 0.65`;

  const foldPh = dsp`abs(((${ph} * (1 + 3 * ${warp})) % 2) - 1)`;

  const stretchRaw = dsp`${ph} * (1 + 4 * ${warp})`;
  const stretchPh = dsp`min(0.999, ${stretchRaw})`;
  const stretchWin = dsp`${stretchRaw} < 1 ? 0.5 - 0.5 * cosTurns(${stretchRaw}) : 0`;

  const remapPh = dsp`((${ph} + 0.34 * ${warp} * sinTurns(${ph} * 2)) % 1 + 1) % 1`;

  const m = dsp`round(${mode})`;
  const pLow = dsp`${m} < 0.5 ? ${bend} : (${m} < 1.5 ? ${asymSync} : ${foldPh})`;
  const pHigh = dsp`${m} < 3.5 ? ${stretchPh} : ${remapPh}`;
  const phase = dsp`${m} < 2.5 ? ${pLow} : ${pHigh}`;
  const win = dsp`abs(${m} - 1) < 0.5 ? ${syncWin} : (abs(${m} - 3) < 0.5 ? ${stretchWin} : 1)`;
  return { phase, win };
}

function traceWavetable(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, connected } = ctx;
  const tbl = ctx.stateBuffer("__wtBanks", WT_DATA.length, WT_DATA, true);
  const drift = traceAnalogDrift(ctx, "wtAna", false);
  const { analog } = drift;

  const aSt = ctx.state("a", 0);
  const syncZSt = ctx.state("wtSyncZ", 0, null);
  const anaInitSt = ctx.state("analogInit", 0, null);

  const needFree = dsp`${analog.on} > 0.5 ? (${anaInitSt.read()} < 0.5 ? 1 : 0) : 0`;
  anaInitSt.write(dsp`${analog.on} > 0.5 ? 1 : ${anaInitSt.read()}`);
  const aPre = dsp`${needFree} > 0.5 ? (${aSt.read()} + ${drift.freePhase}) % 1 : ${aSt.read()}`;

  const syncHigh = dsp`${portScalar(r.Sync)} > 0 ? 1 : 0`;
  const syncEdge = dsp`${syncHigh} > 0.5 ? (${syncZSt.read()} < 0.5 ? 1 : 0) : 0`;
  syncZSt.write(syncHigh);
  const ph = dsp`${syncEdge} > 0.5 ? 0 : ${aPre}`;

  const pitch = dsp`${portScalar(r.Pitch)} + ${p.Tune} + ${drift.pitchSemi}`;
  const hz = dsp`clamp(440 * exp2((${pitch} - 69) / 12), 5, ${sr * 0.44})`;
  const step = dsp`${hz} / ${sr}`;
  aSt.write(dsp`(${ph} + ${step}) % 1`);

  const frameCv = connected.Frame ? portScalar(r.Frame) : ctx.builder.constExpr(0);
  const warpCv = connected.Warp ? portScalar(r.Warp) : ctx.builder.constExpr(0);
  const frameNorm = dsp`clamp(${p.Frame} + ${frameCv} * 0.5, 0, 1) * ${NUM_FRAMES - 1}`;
  const warpVal = dsp`clamp(${p.Warp} + ${warpCv} * 0.5, 0, 1)`;

  const { phase: warped, win } = traceWarpedPhase(dsp, ph, warpVal, p.WarpMode);
  const fmIn = connected.FM ? portScalar(r.FM) : ctx.builder.constExpr(0);
  const scanPh = dsp`((${warped} + ${p.FM} * 0.5 * ${fmIn}) % 1 + 1) % 1`;

  const bankIdx = dsp`clamp(round(${p.Bank}), 0, ${NUM_BANKS - 1})`;
  const f0 = dsp`min(${NUM_FRAMES - 2}, floor(${frameNorm}))`;
  const fFrac = dsp`${frameNorm} - ${f0}`;
  const off0 = dsp`(${bankIdx} * ${NUM_FRAMES} + ${f0}) * ${FRAME_STRIDE}`;
  const off1 = dsp`${off0} + ${FRAME_STRIDE}`;

  const s0 = readFrameSample(dsp, tbl, off0, scanPh);
  const s1 = readFrameSample(dsp, tbl, off1, scanPh);
  const raw = dsp`lerp(${s0}, ${s1}, ${fFrac}) * ${win}`;

  const foldAmt = dsp`1 + 5 * ${p.Fold}`;
  const folded = dsp`1 - abs(((${raw} * ${foldAmt} + 1) % 4) - 2)`;
  const shaped = dsp`lerp(${raw}, ${folded}, ${p.Fold})`;
  ctx.setOutput("Out", traceShapeAnalogOsc(dsp, shaped, analog.warmth, analog.on));
}

function wavetablePlot({ p, c, h, line }: FxPlotContext): void {
  const bank = clamp(Math.round(p.Bank), 0, NUM_BANKS - 1);
  const framePos = clamp(p.Frame, 0, 1) * (NUM_FRAMES - 1);
  const f0 = Math.min(NUM_FRAMES - 2, Math.floor(framePos));
  const frac = framePos - f0;
  const off0 = (bank * NUM_FRAMES + f0) * FRAME_STRIDE;
  const off1 = off0 + FRAME_STRIDE;
  line(
    (x: number) => {
      const idx = Math.floor(clamp(x, 0, 0.999) * FRAME_SIZE);
      const v = WT_DATA[off0 + idx] * (1 - frac) + WT_DATA[off1 + idx] * frac;
      return 0.5 - 0.36 * v;
    },
    "#b7a4ff",
    1.8
  );
  c.font = "11px monospace";
  c.fillStyle = "#e0d6ff";
  c.fillText(`${WT_BANKS[bank]}  ${WT_WARPS[Math.round(p.WarpMode)] ?? "Bend"}`, 9, h - 7);
}

export const wavetableModule: ModuleDefinition = {
  name: "Wavetable Warp",
  color: "#b7a4ff",
  pitched: true,
  defaults: { Pitch: 48 },
  description:
    "Multi-frame wavetable oscillator with continuous phase bend, asymmetric sync, fold, spectral stretch, remap and audio-rate PM.",
  inputs: {
    Pitch: ["pitch"],
    FM: ["audio", "cv", "pitch", "gate", "trigger", "velocity"],
    Sync: ["trigger", "gate"],
    Frame: ["cv"],
    Warp: ["cv"],
  },
  outputs: { Out: "audio" },
  params: {
    Tune: [-36, 36, 0, "st"],
    Bank: [0, NUM_BANKS - 1, 0, "wtBank", 1],
    Frame: [0, 1, 0.35, "%"],
    WarpMode: [0, WT_WARPS.length - 1, 0, "wtWarp", 1],
    Warp: [0, 1, 0.25, "%"],
    FM: [0, 1, 0, "%"],
    Fold: [0, 1, 0, "%"],
  },
  render: wavetablePlot,
  trace: traceWavetable,
};
