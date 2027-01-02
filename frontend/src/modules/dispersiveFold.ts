import { emitAllpass1Chain, emitBiquad } from "../engine/dsp/solvers";
import type { DspTemplateTag, Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portStereo } from "./dspHelpers";
import { type FxPlotContext, TAU, traceBiquadShelfCoeffs, traceTickBiquadCoeffs } from "./fxShared";

const CONTINUOUS = ["audio", "cv", "pitch", "gate", "trigger", "velocity", "stereo"];

function foldTransfer(x: number, drive: number, asym: number, skew: number): number {
  const u = x * drive + asym * 0.65;
  const tri = 1 - Math.abs(((((u + 1) % 4) + 4) % 4) - 2);
  const sinFold = Math.sin(u * Math.PI * 0.5) + 0.35 * Math.sin(u * Math.PI + asym * 1.4);
  const skewed = Math.tanh(sinFold * 0.92);
  return tri * (1 - skew) + skewed * skew;
}

function traceFoldShape(dsp: DspTemplateTag, x: Expr, drive: Expr, asym: Expr, skew: Expr): Expr {
  const u = dsp`${x} * ${drive} + ${asym} * 0.65`;
  const tri = dsp`1 - abs(((${u} + 1) % 4) - 2)`;
  const sinFold = dsp`sinTurns(${u} * 0.25) + 0.35 * sinTurns(${u} * 0.5 + ${asym} * 0.22)`;
  const skewed = dsp`tanh(${sinFold} * 0.92)`;
  return dsp`lerp(${tri}, ${skewed}, ${skew})`;
}

function traceFoldChannel(
  ctx: ModuleTraceContext,
  tag: string,
  input: Expr,
  apCoeff: Expr,
  tiltCf: { b0: Expr; b1: Expr; b2: Expr; a1: Expr; a2: Expr },
  dcAlpha: number
): Expr {
  const { dsp, p } = ctx;
  const fbSt = ctx.state(`${tag}Fb`, 0, null);
  const dcSt = ctx.state(`${tag}Dc`, 0, null);

  const fed = dsp`tanh(${input} + ${fbSt.read()} * ${p.Feedback} * 0.72)`;
  const dispersed = emitAllpass1Chain(ctx, `${tag}Ap`, 8, fed, apCoeff);
  const preDisp = dsp`lerp(${fed}, ${dispersed}, ${p.Disperse})`;
  const tilted = emitBiquad(ctx, `${tag}Tilt`, preDisp, tiltCf);
  const shaped = traceFoldShape(dsp, tilted, p.Drive, p.Asym, p.Skew);

  const dcNext = dsp`${dcSt.read()} + ${dcAlpha} * (${shaped} - ${dcSt.read()})`;
  dcSt.write(dcNext);
  const clean = dsp`${shaped} - ${dcNext}`;
  fbSt.write(dsp`tanh(${clean})`);

  return dsp`lerp(${input}, ${clean}, ${p.Mix})`;
}

function traceDispersiveFold(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, upstreamDomains } = ctx;
  const dcAlpha = 1 - Math.exp((-TAU * 16) / sr);
  const t = dsp`tanHalfPi(clamp(${p.Freq}, 40, ${sr * 0.42}) / ${sr * 0.5})`;
  const apCoeff = dsp`(${t} - 1) / (${t} + 1)`;
  const tiltCf = traceTickBiquadCoeffs(ctx, "fldTilt", [p.Freq, p.Tilt], () =>
    traceBiquadShelfCoeffs(dsp, sr, p.Freq, dsp`${p.Tilt} * 12`, true)
  );

  const isStereo = upstreamDomains.In === "stereo";
  const src = portStereo(ctx, r.In);
  const outL = traceFoldChannel(ctx, "fldL", src.l, apCoeff, tiltCf, dcAlpha);
  if (isStereo) {
    const outR = traceFoldChannel(ctx, "fldR", src.r, apCoeff, tiltCf, dcAlpha);
    const mono = dsp`(${outL} + ${outR}) * 0.5`;
    ctx.setOutput("Out", mono);
    ctx.setStereoOutput("Pair", outL, outR, mono);
  } else {
    ctx.setOutput("Out", outL);
    ctx.setStereoOutput("Pair", outL, outL, outL, false);
  }
}

function foldPlot({ p, c, h, line }: FxPlotContext): void {
  const disp = p.Disperse ?? 0;
  const asym = p.Asym ?? 0;
  const skew = p.Skew ?? 0;
  line(
    (x: number) => {
      const a = 2 * x - 1;
      const wet = foldTransfer(a, p.Drive, asym, skew);
      return 0.5 - 0.36 * clamp(a * (1 - p.Mix) + wet * p.Mix, -1, 1);
    },
    "#ffae78",
    1.8
  );
  if (disp > 0.01) {
    line(
      (x: number) => 0.5 - 0.24 * disp * Math.sin((x * 3 + x * x * 4 * disp) * TAU),
      "#8ce8ff88",
      1.2
    );
  }
  c.font = "11px monospace";
  c.fillStyle = "#ffd9bc";
  c.fillText(`×${p.Drive.toFixed(1)}  Disp ${Math.round(disp * 100)}%`, 9, h - 7);
}

export const dispersiveFold: ModuleDefinition = {
  name: "Wavefolder",
  color: "#ffae78",
  description:
    "Dispersive wavefolder and asymmetric waveshaper. Cascaded all-pass dispersion, frequency-tilted drive, feedback and harmonic skew for elastic midrange bite.",
  inputs: { In: CONTINUOUS },
  outputs: { Out: "audio", Pair: "stereo" },
  params: {
    Drive: [1, 12, 2.1, "×"],
    Asym: [-1, 1, 0, ""],
    Disperse: [0, 1, 0, "%"],
    Freq: [60, 4000, 450, "Hz", 0, "log"],
    Tilt: [-1, 1, 0, ""],
    Feedback: [-0.9, 0.9, 0, "%"],
    Skew: [0, 1, 0, "%"],
    Mix: [0, 1, 0.39, "%"],
  },
  tailGap: 0.03,
  render: foldPlot,
  trace: traceDispersiveFold,
};
