import { emitBiquad, emitStftMorph } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portScalar, portStereo } from "./dspHelpers";
import { type FxPlotContext, traceBiquadBandpassCoeffs, traceTickBiquadCoeffs } from "./fxShared";

export const SPECMORPH_MODES = ["Morph", "Formant", "Intersect", "Bridge"] as const;

function traceResonantBridge(
  ctx: ModuleTraceContext,
  aL: Expr,
  aR: Expr,
  bL: Expr,
  bR: Expr,
  m: Expr,
  bridgeHz: Expr
): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const bell = dsp`sinTurns(0.5 * ${m})`;
  const qMain = dsp`1.2 + (2.5 + 22 * ${p.Tight} * ${p.Tight}) * ${bell}`;
  const mainCf = traceTickBiquadCoeffs(ctx, "smBr1", [bridgeHz, qMain], () =>
    traceBiquadBandpassCoeffs(dsp, sr, bridgeHz, qMain)
  );
  const harmHz = dsp`clamp(${bridgeHz} * 2, 110, ${sr * 0.42})`;
  const harmCf = traceTickBiquadCoeffs(ctx, "smBr2", [harmHz, qMain], () =>
    traceBiquadBandpassCoeffs(dsp, sr, harmHz, dsp`max(1.2, ${qMain} * 0.7)`)
  );

  const mixL = dsp`lerp(${aL}, ${bL}, ${m})`;
  const mixR = dsp`lerp(${aR}, ${bR}, ${m})`;
  const bp1L = emitBiquad(ctx, "smBL1", mixL, mainCf);
  const bp1R = emitBiquad(ctx, "smBR1", mixR, mainCf);
  const bp2L = emitBiquad(ctx, "smBL2", bp1L, mainCf);
  const bp2R = emitBiquad(ctx, "smBR2", bp1R, mainCf);

  const overAmt = dsp`max(0, ${p.Body}) * 0.55`;
  const hL = emitBiquad(ctx, "smHL", mixL, harmCf);
  const hR = emitBiquad(ctx, "smHR", mixR, harmCf);

  const makeup = dsp`1.4 + 2.6 * ${bell} * (0.4 + 0.6 * ${p.Tight})`;
  const ringL = dsp`tanh((${bp2L} + ${hL} * ${overAmt}) * ${makeup})`;
  const ringR = dsp`tanh((${bp2R} + ${hR} * ${overAmt}) * ${makeup})`;
  const bridgeAmt = dsp`${bell} * (0.4 + 0.6 * ${p.Tight})`;

  return {
    l: dsp`lerp(${mixL}, ${ringL}, ${bridgeAmt})`,
    r: dsp`lerp(${mixR}, ${ringR}, ${bridgeAmt})`,
  };
}

function traceSpecMorph(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, connected } = ctx;
  const srcA = portStereo(ctx, r.A);
  const srcB = portStereo(ctx, r.B);

  const morphCv = connected.Morph ? dsp`${portScalar(r.Morph)} * 0.5` : ctx.builder.constExpr(0);
  const m = dsp`clamp(${p.Morph} + ${morphCv}, 0, 1)`;

  const stftL = emitStftMorph(ctx, "smL", {
    inA: srcA.l,
    inB: srcB.l,
    mode: p.Mode,
    morph: m,
    body: p.Body,
    tight: p.Tight,
    smooth: p.Smooth,
    shiftSt: p.Shift,
  });
  const stftR = emitStftMorph(ctx, "smR", {
    inA: srcA.r,
    inB: srcB.r,
    mode: p.Mode,
    morph: m,
    body: p.Body,
    tight: p.Tight,
    smooth: p.Smooth,
    shiftSt: p.Shift,
  });

  const trackedHz = dsp`(${stftL.peakHz} + ${stftR.peakHz}) * 0.5`;
  const pitchHz = dsp`clamp(440 * exp2((clamp(${portScalar(r.Pitch)}, 12, 108) + ${p.Shift} - 69) / 12), 55, ${sr * 0.4})`;
  const autoHz = dsp`clamp(${trackedHz} * exp2(${p.Shift} / 12), 70, ${sr * 0.4})`;
  const bridgeHz = connected.Pitch ? pitchHz : autoHz;

  const bridge = traceResonantBridge(ctx, srcA.l, srcA.r, srcB.l, srcB.r, m, bridgeHz);
  const isBridge = dsp`${p.Mode} > 2.5 ? 1 : 0`;
  const wetL = dsp`${isBridge} > 0.5 ? ${bridge.l} : ${stftL.out}`;
  const wetR = dsp`${isBridge} > 0.5 ? ${bridge.r} : ${stftR.out}`;

  const dryL = dsp`lerp(${srcA.l}, ${srcB.l}, ${m})`;
  const dryR = dsp`lerp(${srcA.r}, ${srcB.r}, ${m})`;
  const outL = dsp`lerp(${dryL}, ${wetL}, ${p.Mix})`;
  const outR = dsp`lerp(${dryR}, ${wetR}, ${p.Mix})`;
  const mono = dsp`(${outL} + ${outR}) * 0.5`;

  ctx.setStereoOutput("Out", outL, outR, mono);
  ctx.setOutput("Mono", mono);
  ctx.setOutput("Peak", trackedHz);
}

function specMorphPlot({ p, c, h, line }: FxPlotContext): void {
  const mode = Math.round(p.Mode);
  const m = clamp(p.Morph, 0, 1);
  const bell = Math.sin(Math.PI * m);
  line(
    (x: number) => 0.72 - 0.46 * (1 - m) * Math.exp(-(((x - 0.28) / 0.18) ** 2)),
    "#78dcf088",
    1.3
  );
  line((x: number) => 0.72 - 0.46 * m * Math.exp(-(((x - 0.72) / 0.18) ** 2)), "#ffaccc88", 1.3);
  line(
    (x: number) => {
      const center = mode === 3 ? 0.5 : 0.28 + 0.44 * m;
      const spread = mode === 3 ? 0.04 + (1 - p.Tight * bell) * 0.16 : 0.09 + (1 - p.Tight) * 0.14;
      const peak = 0.56 * Math.exp(-(((x - center) / spread) ** 2));
      return clamp(0.76 - peak, 0.1, 0.86);
    },
    "#b8f5c8",
    1.9,
    true
  );
  c.font = "11px monospace";
  c.fillStyle = "#dcfce4";
  c.fillText(`${SPECMORPH_MODES[mode] ?? "Morph"}  ${Math.round(m * 100)}%`, 9, h - 7);
}

export const spectralMorphModule: ModuleDefinition = {
  name: "Spectral Morph",
  color: "#b8f5c8",
  description:
    "Timbral A-to-B morpher: STFT geometric morph, formant/excitation cross-synthesis, spectral intersection, and classic resonant pitch-bridge sweep with auto peak tracking or Pitch lock.",
  inputs: {
    A: ["audio", "stereo"],
    B: ["audio", "stereo"],
    Morph: ["cv", "audio", "velocity"],
    Pitch: ["pitch"],
  },
  outputs: { Out: "stereo", Mono: "audio", Peak: "hz" },
  params: {
    Mode: [0, 3, 0, "specmorphMode", 1],
    Morph: [0, 1, 0.5, "%"],
    Body: [-1, 1, 0, ""],
    Tight: [0, 1, 0.55, "%"],
    Smooth: [0, 1, 0.25, "%"],
    Shift: [-12, 12, 0, "st"],
    Mix: [0, 1, 1, "%"],
  },
  tailGap: 0.06,
  render: specMorphPlot,
  trace: traceSpecMorph,
};
