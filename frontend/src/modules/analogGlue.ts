import { allocDelayRing, emitBiquad, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { DspTemplateTag, Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portScalar } from "./dspHelpers";
import {
  CYAN,
  PINK,
  TAU,
  type FxPlotContext,
  makeStereoFx,
  traceBiquadPeakCoeffs,
  traceTickBiquadCoeffs,
} from "./fxShared";

const CONTINUOUS = ["audio", "cv", "pitch", "gate", "trigger", "velocity"];
const GATE = ["trigger", "gate"];

function traceLpg(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const vactrolSt = ctx.state("vactrol", 0);
  const burstSt = ctx.state("lpgBurst", 0, null);
  const prevStrikeSt = ctx.state("lpgPrev", 0, null);
  const ic1St = ctx.state("lpgIc1", 0, null);
  const ic2St = ctx.state("lpgIc2", 0, null);

  const attackAlpha = 1 - Math.exp(-1 / (sr * 0.0022));
  const burstDecay = Math.exp(-1 / (sr * 0.006));

  const hit = dsp`${portScalar(r.Strike)} > 0 ? 1 : 0`;
  const prevStrike = prevStrikeSt.read();
  prevStrikeSt.write(hit);
  const retrigger = dsp`${prevStrike} < 0.5 ? 1 : (${ctx.inputAttack("Strike")} > 0.5 ? 1 : 0)`;
  const edge = dsp`${hit} > 0.5 ? ${retrigger} : 0`;
  const burstPre = dsp`${edge} > 0.5 ? 1 : ${burstSt.read()}`;
  const burst = dsp`${burstPre} > 1e-4 ? ${burstPre} * ${burstDecay} : 0`;
  burstSt.write(burst);

  const cvPos = dsp`max(0, max(${portScalar(r.CV)}, ${burst}))`;
  const target = dsp`clamp(${p.Offset} + ${cvPos}, 0, 1)`;
  const curV = vactrolSt.read();
  const slowTail = dsp`0.32 + 1.68 * pow(max(0, 1 - ${curV}), 0.55 + ${p.Color} * 0.85)`;
  const decaySec = dsp`max(0.005, ${p.Decay} * 0.001 * ${slowTail})`;
  const decayAlpha = dsp`1 - exp(-1 / (${sr} * ${decaySec}))`;
  const alpha = dsp`${target} > ${curV} ? ${attackAlpha} : ${decayAlpha}`;
  const vactrol = dsp`${curV} + (${target} - ${curV}) * ${alpha}`;
  vactrolSt.write(vactrol);

  const x = portScalar(r.In);
  const vcaOnly = dsp`tanh(${x} * (1 + 0.35 * ${p.Color})) * ${vactrol}`;

  const cutExp = dsp`pow(max(0, ${vactrol}), 0.72 + 0.45 * ${p.Color})`;
  const cutHz = dsp`clamp(32 * pow(480, ${cutExp}), 25, ${sr * 0.44})`;
  const g = dsp`tanHalfPi(${cutHz} / ${sr * 0.5})`;
  const k = dsp`2 - 1.72 * ${p.Res} * (0.25 + 0.75 * ${vactrol})`;
  const driven = dsp`tanh(${x} * (1 + 0.65 * ${p.Color}))`;
  const ic1 = ic1St.read();
  const ic2 = ic2St.read();
  const a = dsp`(${ic1} + ${g} * (${driven} - ${ic2})) / (1 + ${g} * (${g} + ${k}))`;
  const b = dsp`${ic2} + ${g} * ${a}`;
  const useFilter = dsp`${p.Mode} >= 0.5 ? 1 : 0`;
  ic1St.write(dsp`${useFilter} > 0.5 ? 2 * ${a} - ${ic1} : ${ic1}`);
  ic2St.write(dsp`${useFilter} > 0.5 ? 2 * ${b} - ${ic2} : ${ic2}`);
  const gain = dsp`${p.Mode} > 1.5 ? pow(max(0, ${vactrol}), 0.78) : 1`;
  const filtOut = dsp`tanh(${b}) * ${gain}`;
  ctx.setOutput("Out", dsp`${useFilter} > 0.5 ? ${filtOut} : ${vcaOnly}`);
}

function lpgPlot({ p, c, w, h, line, live }: FxPlotContext): void {
  const v = typeof live?.vactrol === "number" ? live.vactrol : clamp(p.Offset + 0.55);
  line(
    (x: number) => 0.86 - 0.72 * Math.exp((-4.5 * x) / (0.35 + p.Decay / 1200)),
    "#ffca85",
    1.7,
    true
  );
  c.fillStyle = "#ffca8566";
  c.fillRect(0, h * (0.86 - 0.72 * v), w, 1.5);
  c.font = "11px monospace";
  c.fillStyle = "#ffe5be";
  const label = ["VCA", "LP", "Both"][p.Mode] ?? "Both";
  c.fillText(`${label}  ${Math.round(p.Decay)} ms`, 9, h - 7);
}

const ENS_PHASES = [0, (TAU * 1) / 3, (TAU * 2) / 3];
const ENS_L_WEIGHTS: ReadonlyArray<[number, number]> = [
  [1, 0],
  [0.72, 0.28],
  [0.38, 0.62],
];
const ENS_R_WEIGHTS: ReadonlyArray<[number, number]> = [
  [0.62, 0.38],
  [0.28, 0.72],
  [0, 1],
];

function traceEnsembleWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const ringL = allocDelayRing(ctx, "ensL", 0.04);
  const ringR = allocDelayRing(ctx, "ensR", 0.04);
  const slowSt = ctx.state("a", 0);
  const fastSt = ctx.state("ensFast", 0, null);
  const lpLSt = ctx.state("ensLpL", 0, null);
  const lpRSt = ctx.state("ensLpR", 0, null);
  const baseLag = sr * 0.0085;

  const isMode2 = dsp`${p.Mode} > 1.5 ? 1 : 0`;
  const slowHz = dsp`${p.Mode} < 0.5 ? 0.48 : (${p.Mode} < 1.5 ? 0.86 : 0.64)`;
  const fastHz = dsp`${isMode2} > 0.5 ? 5.9 : 5.2`;
  const depthSec = dsp`(${isMode2} > 0.5 ? 0.0052 : 0.0038) * ${p.Depth}`;
  const shimSec = dsp`0.0014 * ${p.Shimmer} * (${isMode2} > 0.5 ? 1.25 : 0.85)`;
  const alpha = dsp`1 - exp((-${TAU} * (15500 - 11500 * ${p.Warmth})) / ${sr})`;
  const drive = dsp`1 + 1.4 * ${p.Warmth}`;

  emitDelayWrite(ctx, ringL, dsp`tanh(${inL} * ${drive}) / ${drive}`);
  emitDelayWrite(ctx, ringR, dsp`tanh(${inR} * ${drive}) / ${drive}`);

  const slowPh = slowSt.read();
  const fastPh = fastSt.read();
  let outL: Expr = ctx.builder.constExpr(0);
  let outR: Expr = ctx.builder.constExpr(0);
  for (let i = 0; i < 3; i++) {
    const ph = ENS_PHASES[i];
    const mod = dsp`sin(${slowPh} + ${ph}) * ${depthSec} + sin(${fastPh} + ${ph * 1.5}) * ${shimSec}`;
    const lag = dsp`max(2, ${baseLag} + ${sr} * ${mod})`;
    const tapL = emitDelayRead(ctx, ringL, dsp`${lag} + 1`);
    const tapR = emitDelayRead(ctx, ringR, dsp`${lag} + ${sr * 0.0007 * (i - 1) + 1}`);
    const [wlL, wlR] = ENS_L_WEIGHTS[i];
    const [wrL, wrR] = ENS_R_WEIGHTS[i];
    outL = dsp`${outL} + ${tapL} * ${wlL} + ${tapR} * ${wlR}`;
    outR = dsp`${outR} + ${tapL} * ${wrL} + ${tapR} * ${wrR}`;
  }

  const nextLpL = dsp`${lpLSt.read()} + ${alpha} * (${outL} * 0.42 - ${lpLSt.read()})`;
  const nextLpR = dsp`${lpRSt.read()} + ${alpha} * (${outR} * 0.42 - ${lpRSt.read()})`;
  lpLSt.write(nextLpL);
  lpRSt.write(nextLpR);

  slowSt.write(dsp`(${slowPh} + (${TAU} * ${slowHz}) / ${sr}) % ${TAU}`);
  fastSt.write(dsp`(${fastPh} + (${TAU} * ${fastHz}) / ${sr}) % ${TAU}`);
  return { l: nextLpL, r: nextLpR };
}

function ensemblePlot({ p, line, live, dot, w, h }: FxPlotContext): void {
  const phase = typeof live?.phase === "number" ? live.phase : 0;
  const cols = [CYAN, "#a3f2cf", PINK];
  for (let i = 0; i < 3; i++) {
    const off = (TAU * i) / 3;
    const y = (u: number) =>
      0.5 + 0.26 * p.Depth * Math.sin(u + off) + 0.08 * p.Shimmer * Math.sin(5 * u + off);
    line((x: number) => y(x * TAU), cols[i], 1.35);
    if (live) dot((w * phase) / TAU, h * y(phase), 2.8, cols[i]);
  }
}

function traceSaturateTape(dsp: DspTemplateTag, x: Expr, g: Expr, asym: Expr, invNorm: Expr): Expr {
  return dsp`(tanh(${x} * ${g} + ${asym}) - tanh(${asym})) * ${invNorm}`;
}

function traceTapeWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const ringL = allocDelayRing(ctx, "tapeL", 0.02);
  const ringR = allocDelayRing(ctx, "tapeR", 0.02);
  const wowSt = ctx.state("tapeWow", 0, null);
  const fltSt = ctx.state("tapeFlt", 0.23, null);
  const prevLSt = ctx.state("tapePrL", 0, null);
  const prevRSt = ctx.state("tapePrR", 0, null);
  const hfLSt = ctx.state("tapeHfL", 0, null);
  const hfRSt = ctx.state("tapeHfR", 0, null);

  const bumpCoeffs = traceTickBiquadCoeffs(ctx, "tapeBump", [p.Speed, p.Bump], () => {
    const hz = dsp`${p.Speed} < 0.5 ? 56 : (${p.Speed} < 1.5 ? 78 : 112)`;
    return traceBiquadPeakCoeffs(dsp, sr, hz, 1.15, dsp`${p.Bump} * 5.2`);
  });

  const bl = emitBiquad(ctx, "tapeBqL", inL, bumpCoeffs);
  const br = emitBiquad(ctx, "tapeBqR", inR, bumpCoeffs);
  const g = dsp`1 + 4.2 * ${p.Drive} * ${p.Drive}`;
  const invNorm = dsp`1 / tanh(${g})`;
  const asym = dsp`0.08 * ${p.Drive}`;

  const midL = dsp`(${prevLSt.read()} + ${bl}) * 0.5`;
  const midR = dsp`(${prevRSt.read()} + ${br}) * 0.5`;
  prevLSt.write(bl);
  prevRSt.write(br);

  const satL = dsp`(${traceSaturateTape(dsp, midL, g, asym, invNorm)} + ${traceSaturateTape(dsp, bl, g, asym, invNorm)}) * 0.5`;
  const satR = dsp`(${traceSaturateTape(dsp, midR, g, asym, invNorm)} + ${traceSaturateTape(dsp, br, g, asym, invNorm)}) * 0.5`;

  const energy = dsp`min(1, (abs(${satL}) + abs(${satR})) * 0.5)`;
  const baseCut = dsp`${p.Speed} < 0.5 ? 10500 : (${p.Speed} < 1.5 ? 15200 : 19500)`;
  const cut = dsp`max(2200, ${baseCut} * (1 - 0.52 * ${p.Glue} * ${energy}))`;
  const alpha = dsp`1 - exp((-${TAU} * ${cut}) / ${sr})`;
  const hfL = dsp`${hfLSt.read()} + ${alpha} * (${satL} - ${hfLSt.read()})`;
  const hfR = dsp`${hfRSt.read()} + ${alpha} * (${satR} - ${hfRSt.read()})`;
  hfLSt.write(hfL);
  hfRSt.write(hfR);

  const bleed = dsp`0.045 * ${p.Glue}`;
  emitDelayWrite(ctx, ringL, dsp`${hfL} + ${hfR} * ${bleed}`);
  emitDelayWrite(ctx, ringR, dsp`${hfR} + ${hfL} * ${bleed}`);

  const wow = wowSt.read();
  const flt = fltSt.read();
  const driftL = dsp`${p.Flutter} * (0.0022 * sinTurns(${wow}) + 0.00038 * sinTurns(${flt}))`;
  const driftR = dsp`${p.Flutter} * (0.0022 * sin(${TAU} * ${wow} + 0.4) + 0.00038 * sin(${TAU} * ${flt} + 1.1))`;
  const centerPlus1 = sr * 0.004 + 1;
  const wetL = emitDelayRead(ctx, ringL, dsp`${centerPlus1} + ${sr} * ${driftL}`);
  const wetR = emitDelayRead(ctx, ringR, dsp`${centerPlus1} + ${sr} * ${driftR}`);

  wowSt.write(dsp`(${wow} + ${0.58 / sr}) % 1`);
  fltSt.write(dsp`(${flt} + ${6.9 / sr}) % 1`);
  return { l: wetL, r: wetR };
}

function tapePlot({ p, c, h, line }: FxPlotContext): void {
  const drive = 1 + 4.2 * p.Drive * p.Drive;
  line(
    (x: number) => 0.5 - 0.36 * (Math.tanh((x * 2 - 1) * drive) / Math.tanh(drive)),
    "#f7be8b",
    1.8
  );
  c.font = "11px monospace";
  c.fillStyle = "#ffe0c2";
  const ips = ["7.5 ips", "15 ips", "30 ips"][p.Speed] ?? "15 ips";
  c.fillText(`${ips}  Bump ${Math.round(p.Bump * 100)}%`, 9, h - 7);
}

export const analogGlueModules: Record<string, ModuleDefinition> = {
  lpg: {
    name: "Low-Pass Gate",
    color: "#ffca85",
    inputs: { In: CONTINUOUS, CV: CONTINUOUS, Strike: GATE },
    outputs: { Out: "audio" },
    params: {
      Offset: [0, 1, 0.06, "%"],
      Decay: [20, 2500, 320, "ms", 0, "log"],
      Res: [0, 1, 0.25, "%"],
      Mode: [0, 2, 2, "lpgMode", 1],
      Color: [0, 1, 0.48, "%"],
    },
    description:
      "Buchla-style vactrol low-pass gate. Strike triggers an optical LED/LDR decay coupling amplitude and low-pass brightness.",
    prepare: () => () => {},
    trace: traceLpg,
    render: lpgPlot,
  },
  ensemble: makeStereoFx({
    name: "BBD Ensemble",
    color: "#7ee8dc",
    description:
      "Three-phase bucket-brigade stereo ensemble chorus inspired by classic Juno and Solina strings.",
    params: {
      Mode: [0, 2, 2, "ensMode", 1],
      Depth: [0, 1, 0.58, "%"],
      Shimmer: [0, 1, 0.42, "%"],
      Warmth: [0, 1, 0.45, "%"],
      Mix: [0, 1, 0.55, "%"],
    },
    tailGap: 0.04,
    render: ensemblePlot,
    traceWet: traceEnsembleWet,
  }),
  tape: makeStereoFx({
    name: "Tape & Console",
    color: "#f7be8b",
    description:
      "Analog tape and console warmer with speed-tuned head bump, 2x-oversampled hysteresis saturation, HF self-erasure, and wow/flutter.",
    params: {
      Drive: [0, 1, 0.34, "%"],
      Bump: [0, 1, 0.3, "%"],
      Speed: [0, 2, 1, "tapeSpeed", 1],
      Flutter: [0, 1, 0.16, "%"],
      Glue: [0, 1, 0.3, "%"],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.02,
    render: tapePlot,
    traceWet: traceTapeWet,
  }),
};
