import { emitBiquad, emitHilbertBranch } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portStereo } from "./dspHelpers";
import {
  type FxPlotContext,
  makeStereoFx,
  traceBiquadBandpassCoeffs,
  traceBiquadHighpassCoeffs,
  traceTickBiquadCoeffs,
} from "./fxShared";

function traceFreqShift(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const dry = portStereo(ctx, r.In);
  const monoIn = dsp`(${dry.l} + ${dry.r}) * 0.5`;
  const phSt = ctx.state("fsPh", 0, null);
  const fbSt = ctx.state("fsFb", 0, null);

  const drive = dsp`tanh(${monoIn} + ${fbSt.read()} * ${p.Feedback} * 0.82)`;
  const re = emitHilbertBranch(ctx, "fsHil0", 0, drive);
  const im = emitHilbertBranch(ctx, "fsHil1", 1, drive);

  const hz = dsp`${p.Shift} + ${p.Fine}`;
  const ph = dsp`((${phSt.read()} + ${hz} / ${sr}) % 1 + 1) % 1`;
  phSt.write(ph);
  const cs = dsp`cosTurns(${ph})`;
  const sn = dsp`sinTurns(${ph})`;

  const up = dsp`${re} * ${cs} - ${im} * ${sn}`;
  const down = dsp`${re} * ${cs} + ${im} * ${sn}`;
  fbSt.write(up);

  const wetL = up;
  const wetR = dsp`lerp(${up}, ${down}, ${p.Spread})`;
  const outL = dsp`lerp(${dry.l}, ${wetL}, ${p.Mix})`;
  const outR = dsp`lerp(${dry.r}, ${wetR}, ${p.Mix})`;
  ctx.setStereoOutput("Out", outL, outR, dsp`(${outL} + ${outR}) * 0.5`);
  ctx.setOutput("Up", up);
  ctx.setOutput("Down", down);
}

function freqShiftPlot({ p, c, h, line }: FxPlotContext): void {
  const hz = p.Shift + p.Fine;
  const off = clamp(hz / 600, -0.35, 0.35);
  line((x: number) => 0.5 - 0.3 * Math.sin(x * Math.PI * 6), "#5d7275", 1);
  line((x: number) => 0.5 - 0.34 * Math.sin((x + off) * Math.PI * 8), "#8ce8d8", 1.9);
  c.font = "11px monospace";
  c.fillStyle = "#cff7f0";
  c.fillText(
    `${hz >= 0 ? "+" : ""}${hz.toFixed(1)} Hz  FB ${Math.round(p.Feedback * 100)}%`,
    9,
    h - 7
  );
}

const VOCODER_BANDS = [140, 220, 340, 510, 740, 1060, 1480, 2050, 2820, 3850, 5150, 6750] as const;

function traceVocoderBand(
  ctx: ModuleTraceContext,
  idx: number,
  hz: number,
  modIn: Expr,
  carIn: Expr,
  shiftRatio: Expr,
  atk: Expr,
  rel: Expr
): Expr {
  const { dsp, sr } = ctx;
  const modCf = traceTickBiquadCoeffs(ctx, `vcMCf${idx}`, [], () =>
    traceBiquadBandpassCoeffs(dsp, sr, Math.min(sr * 0.43, hz), 4.2)
  );
  const carCf = traceTickBiquadCoeffs(ctx, `vcCCf${idx}`, [shiftRatio], () =>
    traceBiquadBandpassCoeffs(dsp, sr, dsp`clamp(${hz} * ${shiftRatio}, 70, ${sr * 0.43})`, 4.2)
  );
  const envSt = ctx.state(`vcEnv${idx}`, 0, null);
  const mBand = emitBiquad(ctx, `vcM${idx}`, modIn, modCf);
  const mag = dsp`abs(${mBand})`;
  const prev = envSt.read();
  const env = dsp`${prev} + (${mag} - ${prev}) * (${mag} > ${prev} ? ${atk} : ${rel})`;
  envSt.write(env);
  const cBand = emitBiquad(ctx, `vcC${idx}`, carIn, carCf);
  return dsp`${cBand} * min(4, ${env} * 4.5)`;
}

function traceVocoderWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr, connected } = ctx;
  const car = dsp`(${inL} + ${inR}) * 0.5`;
  const modPair = connected.Mod ? portStereo(ctx, r.Mod) : { l: inL, r: inR };
  const mod = dsp`(${modPair.l} + ${modPair.r}) * 0.5`;
  const shiftRatio = dsp`exp2(${p.Shift} / 12)`;
  const atk = dsp`1 - exp(-1 / max(1, ${sr * 0.004}))`;
  const rel = dsp`1 - exp(-1 / max(1, ${sr * 0.001} * ${p.Release}))`;
  const hpCf = traceTickBiquadCoeffs(ctx, "vcHp", [], () =>
    traceBiquadHighpassCoeffs(dsp, sr, 5500, 0.8)
  );

  let sumL: Expr = ctx.builder.constExpr(0);
  let sumR: Expr = ctx.builder.constExpr(0);
  for (let i = 0; i < VOCODER_BANDS.length; i++) {
    const bOut = traceVocoderBand(ctx, i, VOCODER_BANDS[i], mod, car, shiftRatio, atk, rel);
    const wL = i % 2 === 0 ? 1.12 : 0.88;
    const wR = i % 2 === 0 ? 0.88 : 1.12;
    sumL = i === 0 ? dsp`${bOut} * ${wL}` : dsp`${sumL} + ${bOut} * ${wL}`;
    sumR = i === 0 ? dsp`${bOut} * ${wR}` : dsp`${sumR} + ${bOut} * ${wR}`;
  }
  const sizzle = dsp`${emitBiquad(ctx, "vcSiz", mod, hpCf)} * ${p.Sizzle} * 0.65`;
  return {
    l: dsp`tanh((${sumL} * 0.55 + ${sizzle}) * 1.1)`,
    r: dsp`tanh((${sumR} * 0.55 + ${sizzle}) * 1.1)`,
  };
}

function vocoderPlot({ p, c, w, h }: FxPlotContext): void {
  const n = VOCODER_BANDS.length;
  const barW = (w - 22) / n - 2;
  for (let i = 0; i < n; i++) {
    const pos = i / (n - 1);
    const formant = Math.exp(-((pos - clamp(0.45 + p.Shift / 36, 0.1, 0.9)) ** 2) * 14);
    const hi = i >= n - 2 ? p.Sizzle * 0.6 : 0;
    const amp = clamp(0.18 + 0.68 * formant + hi, 0.1, 0.95);
    const bh = amp * (h * 0.58);
    c.fillStyle = "#88e6b4";
    c.fillRect(11 + i * (barW + 2), h * 0.74 - bh, Math.max(2, barW), bh);
  }
  c.font = "11px monospace";
  c.fillStyle = "#cffae3";
  const sh = p.Shift >= 0 ? `+${Math.round(p.Shift)}` : `${Math.round(p.Shift)}`;
  c.fillText(`12-band  Shift ${sh} st  Rel ${Math.round(p.Release)} ms`, 9, h - 7);
}

export const spectralFxModules: Record<string, ModuleDefinition> = {
  freqshift: {
    name: "Freq Shifter",
    color: "#8ce8d8",
    description:
      "Single-sideband Hilbert frequency shifter with linear Hz shift, stereo Up/Down spread, and barberpole feedback.",
    inputs: { In: ["audio", "stereo"] },
    outputs: { Out: "stereo", Up: "audio", Down: "audio" },
    params: {
      Shift: [-500, 500, 35, "Hz"],
      Fine: [-20, 20, 0, "Hz"],
      Spread: [0, 1, 0.5, "%"],
      Feedback: [0, 0.85, 0.2, "%"],
      Mix: [0, 1, 0.75, "%"],
    },
    render: freqShiftPlot,
    trace: traceFreqShift,
  },
  vocoder: makeStereoFx({
    name: "Vocoder",
    color: "#88e6b4",
    description:
      "12-band analog channel vocoder. Patch a synth or noise into In (carrier) and drums or voice into Mod (modulator) to imprint rhythm and formants.",
    extraInputs: { Mod: ["audio", "stereo"] },
    params: {
      Shift: [-12, 12, 0, "st"],
      Release: [8, 250, 35, "ms", 0, "log"],
      Sizzle: [0, 1, 0.25, "%"],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.05,
    render: vocoderPlot,
    traceWet: traceVocoderWet,
  }),
};
