import { allocDelayRing, emitBiquad, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { DspTemplateTag, Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import {
  CYAN,
  PINK,
  TAU,
  type FxPlotContext,
  makeStereoFx,
  traceBiquadHighpassCoeffs,
  traceBiquadLowpassCoeffs,
  traceTickBiquadCoeffs,
} from "./fxShared";

function traceFlangerWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const ringL = allocDelayRing(ctx, "flgL", 0.03);
  const ringR = allocDelayRing(ctx, "flgR", 0.03);
  const phSt = ctx.state("a", 0);

  const ph = phSt.read();
  const manualSec = dsp`0.00035 + 0.009 * ${p.Manual}`;
  const depthSec = dsp`0.0045 * ${p.Depth}`;
  const lagL = dsp`max(1.5, ${sr} * (${manualSec} + ${depthSec} * (0.5 + 0.5 * sin(${ph}))))`;
  const lagR = dsp`max(1.5, ${sr} * (${manualSec} + ${depthSec} * (0.5 + 0.5 * sin(${ph} + ${p.Width} * ${Math.PI}))))`;
  const outL = emitDelayRead(ctx, ringL, lagL);
  const outR = emitDelayRead(ctx, ringR, lagR);
  emitDelayWrite(ctx, ringL, dsp`tanh(${inL} + ${outL} * ${p.Feedback})`);
  emitDelayWrite(ctx, ringR, dsp`tanh(${inR} + ${outR} * ${p.Feedback})`);
  phSt.write(dsp`(${ph} + (${TAU} * ${p.Rate}) / ${sr}) % ${TAU}`);
  return { l: outL, r: outR };
}

function flangerPlot({ p, line, live, dot, w, h }: FxPlotContext): void {
  const phase = typeof live?.phase === "number" ? live.phase : 0;
  for (let side = 0; side < 2; side++) {
    const col = side ? PINK : CYAN;
    const off = side * p.Width * Math.PI;
    const y = (u: number) => 0.5 - 0.28 * p.Depth * Math.sin(u + off);
    line((x: number) => y(x * TAU), col, 1.5);
    if (live) dot((w * phase) / TAU, h * y(phase), 2.8, col);
  }
}

function traceShapeWave(dsp: DspTemplateTag, ph: Expr, shape: Expr): Expr {
  const sVal = dsp`sin(${ph})`;
  const drive = dsp`1 + (${shape} - 0.5) * 14`;
  const shaped = dsp`${shape} <= 0.5 ? ${sVal} : tanh(${sVal} * ${drive})`;
  return dsp`0.5 + 0.5 * ${shaped}`;
}

function traceTremoloWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const phSt = ctx.state("a", 0);
  const lpCf = traceTickBiquadCoeffs(ctx, "trmLp", [], () =>
    traceBiquadLowpassCoeffs(dsp, sr, 650, 0.707)
  );
  const hpCf = traceTickBiquadCoeffs(ctx, "trmHp", [], () =>
    traceBiquadHighpassCoeffs(dsp, sr, 650, 0.707)
  );

  const ph = phSt.read();
  const stereoOff = dsp`${p.Mode} > 1.5 ? ${Math.PI} : ${p.Spread} * ${Math.PI}`;
  const phR = dsp`${ph} + ${stereoOff}`;
  const phHiL = dsp`${ph} + ${Math.PI}`;
  const phHiR = dsp`${phR} + ${Math.PI}`;
  const mL = dsp`1 - ${p.Depth} * ${traceShapeWave(dsp, ph, p.Shape)}`;
  const mR = dsp`1 - ${p.Depth} * ${traceShapeWave(dsp, phR, p.Shape)}`;
  const mHiL = dsp`1 - ${p.Depth} * ${traceShapeWave(dsp, phHiL, p.Shape)}`;
  const mHiR = dsp`1 - ${p.Depth} * ${traceShapeWave(dsp, phHiR, p.Shape)}`;

  const lpL = emitBiquad(ctx, "trmLpL", inL, lpCf);
  const hpL = emitBiquad(ctx, "trmHpL", inL, hpCf);
  const lpR = emitBiquad(ctx, "trmLpR", inR, lpCf);
  const hpR = emitBiquad(ctx, "trmHpR", inR, hpCf);
  const isHarm = dsp`${p.Mode} > 0.5 ? (${p.Mode} < 1.5 ? 1 : 0) : 0`;

  phSt.write(dsp`(${ph} + (${TAU} * ${p.Rate}) / ${sr}) % ${TAU}`);
  return {
    l: dsp`${isHarm} > 0.5 ? ${lpL} * ${mL} + ${hpL} * ${mHiL} : ${inL} * ${mL}`,
    r: dsp`${isHarm} > 0.5 ? ${lpR} * ${mR} + ${hpR} * ${mHiR} : ${inR} * ${mR}`,
  };
}

function tremoloPlot({ p, line, live, dot, w, h }: FxPlotContext): void {
  const phase = typeof live?.phase === "number" ? live.phase : 0;
  const off = p.Mode === 2 ? Math.PI : p.Spread * Math.PI;
  for (let side = 0; side < 2; side++) {
    const col = side ? PINK : CYAN;
    const y = (u: number) => 0.2 + 0.6 * p.Depth * (0.5 + 0.5 * Math.sin(u + side * off));
    line((x: number) => y(x * TAU), col, 1.45);
    if (live) dot((w * phase) / TAU, h * y(phase), 2.8, col);
  }
}

function traceRotaryWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const ringL = allocDelayRing(ctx, "rotL", 0.03);
  const ringR = allocDelayRing(ctx, "rotR", 0.03);
  const hornSt = ctx.state("a", 0);
  const drumSt = ctx.state("rotDrum", 0, null);
  const lpCf = traceTickBiquadCoeffs(ctx, "rotLp", [], () =>
    traceBiquadLowpassCoeffs(dsp, sr, 800, 0.707)
  );
  const hpCf = traceTickBiquadCoeffs(ctx, "rotHp", [], () =>
    traceBiquadHighpassCoeffs(dsp, sr, 800, 0.707)
  );

  const drive = dsp`1 + 2.8 * ${p.Drive}`;
  const invNorm = dsp`1 / tanh(${drive})`;
  emitDelayWrite(ctx, ringL, dsp`tanh(${inL} * ${drive}) * ${invNorm}`);
  emitDelayWrite(ctx, ringR, dsp`tanh(${inR} * ${drive}) * ${invNorm}`);

  const hornPh = hornSt.read();
  const drumPh = drumSt.read();
  const hornHz = dsp`${p.Mode} < 0.5 ? 0.5 + 9 * ${p.Speed} : (${p.Mode} < 1.5 ? 0.8 + 1.4 * ${p.Speed} : 4.2 + 4.4 * ${p.Speed})`;
  const drumHz = dsp`${hornHz} * 0.78`;
  const depthSamples = dsp`${sr * 0.0028} * ${p.Depth}`;
  const basePlus1 = sr * 0.0045 + 1;

  const hTapL = emitDelayRead(ctx, ringL, dsp`${basePlus1} + ${depthSamples} * sin(${hornPh})`);
  const hTapR = emitDelayRead(ctx, ringR, dsp`${basePlus1} + ${depthSamples} * cos(${hornPh})`);
  const dTapL = emitDelayRead(
    ctx,
    ringL,
    dsp`${basePlus1} + ${depthSamples} * 0.65 * sin(${drumPh} + 0.5)`
  );
  const dTapR = emitDelayRead(
    ctx,
    ringR,
    dsp`${basePlus1} + ${depthSamples} * 0.65 * cos(${drumPh} + 0.5)`
  );

  const cosH = dsp`0.28 * ${p.Depth} * cos(${hornPh})`;
  const cosD = dsp`0.22 * ${p.Depth} * cos(${drumPh})`;
  const hornL = dsp`${emitBiquad(ctx, "rotHpL", hTapL, hpCf)} * (0.72 + ${cosH})`;
  const hornR = dsp`${emitBiquad(ctx, "rotHpR", hTapR, hpCf)} * (0.72 - ${cosH})`;
  const drumL = dsp`${emitBiquad(ctx, "rotLpL", dTapL, lpCf)} * (0.78 + ${cosD})`;
  const drumR = dsp`${emitBiquad(ctx, "rotLpR", dTapR, lpCf)} * (0.78 - ${cosD})`;

  hornSt.write(dsp`(${hornPh} + (${TAU} * ${hornHz}) / ${sr}) % ${TAU}`);
  drumSt.write(dsp`(${drumPh} + (${TAU} * ${drumHz}) / ${sr}) % ${TAU}`);
  const isVib = dsp`${p.Mode} < 0.5 ? 1 : 0`;
  return {
    l: dsp`${isVib} > 0.5 ? ${hTapL} : ${hornL} + ${drumL}`,
    r: dsp`${isVib} > 0.5 ? ${hTapR} : ${hornR} + ${drumR}`,
  };
}

function rotaryPlot({ p, line, live, dot, w, h }: FxPlotContext): void {
  const phase = typeof live?.phase === "number" ? live.phase : 0;
  line((x: number) => 0.34 + 0.22 * p.Depth * Math.sin(x * TAU), CYAN, 1.5);
  line((x: number) => 0.66 + 0.22 * p.Depth * Math.cos(x * TAU), PINK, 1.5);
  if (live) {
    dot((w * phase) / TAU, h * (0.34 + 0.22 * p.Depth * Math.sin(phase)), 2.8, CYAN);
    dot((w * phase) / TAU, h * (0.66 + 0.22 * p.Depth * Math.cos(phase)), 2.8, PINK);
  }
}

export const modFxModules: Record<string, ModuleDefinition> = {
  flanger: makeStereoFx({
    name: "Flanger",
    color: "#8ce2ff",
    description: "Short modulated stereo comb filter with bipolar jet or hollow tubular feedback.",
    params: {
      Rate: [0.03, 8, 0.32, "Hz", 0, "log"],
      Depth: [0, 1, 0.65, "%"],
      Manual: [0, 1, 0.22, "%"],
      Feedback: [-0.94, 0.94, 0.58, "%"],
      Width: [0, 1, 0.5, "%"],
      Mix: [0, 1, 0.5, "%"],
    },
    tailGap: 0.04,
    render: flangerPlot,
    traceWet: traceFlangerWet,
  }),
  tremolo: makeStereoFx({
    name: "Tremolo",
    color: "#a7f0be",
    description:
      "Classic amplitude tremolo, Fender-style harmonic crossover tremolo, and stereo auto-pan.",
    params: {
      Mode: [0, 2, 0, "tremMode", 1],
      Rate: [0.2, 24, 4.5, "Hz", 0, "log"],
      Depth: [0, 1, 0.68, "%"],
      Spread: [0, 1, 0.25, "%"],
      Shape: [0, 1, 0.25, "%"],
    },
    withMonoOut: true,
    tailGap: 0.01,
    render: tremoloPlot,
    traceWet: traceTremoloWet,
  }),
  rotary: makeStereoFx({
    name: "Rotary",
    color: "#d4b5ff",
    description:
      "True pitch vibrato and Leslie-style horn/drum rotary speaker with Doppler sweep and cabinet swirl.",
    params: {
      Mode: [0, 3, 2, "rotaryMode", 1],
      Speed: [0, 1, 0.5, "%"],
      Depth: [0, 1, 0.65, "%"],
      Drive: [0, 1, 0.22, "%"],
      Mix: [0, 1, 0.85, "%"],
    },
    tailGap: 0.03,
    render: rotaryPlot,
    traceWet: traceRotaryWet,
  }),
};
