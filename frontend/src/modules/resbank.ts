import { allocDelayRing, emitBiquad, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { DspTemplateTag, Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portScalar } from "./dspHelpers";
import {
  type FxPlotContext,
  TAU,
  makeStereoFx,
  traceBiquadBandpassCoeffs,
  traceBiquadPeakCoeffs,
  traceTickBiquadCoeffs,
} from "./fxShared";

export const RESBANK_MODES = ["Peak", "Notch", "Band", "Feedback"] as const;
const BAND_COUNT = 4;

function bandRatioExpr(dsp: DspTemplateTag, idx: number, spacing: Expr, disp: Expr): Expr {
  const linear = dsp`1 + ${idx} * (0.28 + 1.45 * ${spacing})`;
  const warp = dsp`exp2(${disp} * ${idx * idx} * 0.22)`;
  return dsp`${linear} * ${warp}`;
}

function traceFilterBankMode(
  ctx: ModuleTraceContext,
  inL: Expr,
  inR: Expr,
  baseHz: Expr,
  lfoPhase: Expr
): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const fbLSt = ctx.state("rbFbL", 0, null);
  const fbRSt = ctx.state("rbFbR", 0, null);
  const dampLSt = ctx.state("rbDmpL", 0, null);
  const dampRSt = ctx.state("rbDmpR", 0, null);

  const driveGain = dsp`1 + 6 * ${p.Drive} * ${p.Drive}`;
  const fbScale = dsp`${p.Resonance} * 0.42`;
  const srcL = dsp`tanh((${inL} + ${fbLSt.read()} * ${fbScale}) * ${driveGain}) / sqrt(${driveGain})`;
  const srcR = dsp`tanh((${inR} + ${fbRSt.read()} * ${fbScale}) * ${driveGain}) / sqrt(${driveGain})`;

  const isNotch = dsp`abs(${p.Mode} - 1) < 0.5 ? 1 : 0`;
  const isBand = dsp`abs(${p.Mode} - 2) < 0.5 ? 1 : 0`;
  const qVal = dsp`0.9 + 9.5 * ${p.Resonance} * ${p.Resonance}`;
  const gainDb = dsp`${isNotch} > 0.5 ? -(6 + 20 * ${p.Resonance}) : 5 + 16 * ${p.Resonance}`;

  let parL: Expr = ctx.builder.constExpr(0);
  let parR: Expr = ctx.builder.constExpr(0);
  let serL: Expr = srcL;
  let serR: Expr = srcR;

  for (let i = 0; i < BAND_COUNT; i++) {
    const ratio = bandRatioExpr(dsp, i, p.Spacing, p.Dispersion);
    const drift = dsp`exp2(${p.Motion} * 0.35 * sinTurns(${lfoPhase} * ${1 + i * 0.37} + ${i * 0.23}))`;
    const hz = dsp`clamp(${baseHz} * ${ratio} * ${drift}, 30, ${sr * 0.42})`;
    const cf = traceTickBiquadCoeffs(ctx, `rbCf${i}`, [hz, qVal, gainDb, isBand], () => {
      const pk = traceBiquadPeakCoeffs(dsp, sr, hz, qVal, gainDb);
      const bp = traceBiquadBandpassCoeffs(dsp, sr, hz, qVal);
      return {
        b0: dsp`${isBand} > 0.5 ? ${bp.b0} : ${pk.b0}`,
        b1: dsp`${isBand} > 0.5 ? ${bp.b1} : ${pk.b1}`,
        b2: dsp`${isBand} > 0.5 ? ${bp.b2} : ${pk.b2}`,
        a1: dsp`${isBand} > 0.5 ? ${bp.a1} : ${pk.a1}`,
        a2: dsp`${isBand} > 0.5 ? ${bp.a2} : ${pk.a2}`,
      };
    });

    const pL = emitBiquad(ctx, `rbPL${i}`, srcL, cf);
    const pR = emitBiquad(ctx, `rbPR${i}`, srcR, cf);
    const pan = (i % 2 === 0 ? 1 : -1) * 0.14;
    parL = i === 0 ? dsp`${pL} * ${1 + pan}` : dsp`${parL} + ${pL} * ${1 + pan}`;
    parR = i === 0 ? dsp`${pR} * ${1 - pan}` : dsp`${parR} + ${pR} * ${1 - pan}`;

    serL = emitBiquad(ctx, `rbSL${i}`, serL, cf);
    serR = emitBiquad(ctx, `rbSR${i}`, serR, cf);
  }

  const bandBoost = dsp`${isBand} > 0.5 ? 2.4 : 1`;
  const normParL = dsp`${parL} * 0.38 * ${bandBoost}`;
  const normParR = dsp`${parR} * 0.38 * ${bandBoost}`;
  const serBoost = dsp`${isBand} > 0.5 ? 2.8 : 1`;
  const wetL = dsp`tanh(lerp(${normParL}, ${serL} * ${serBoost}, ${p.Coupling}))`;
  const wetR = dsp`tanh(lerp(${normParR}, ${serR} * ${serBoost}, ${p.Coupling}))`;

  const dampAlpha = dsp`1 - exp((-${TAU} * (14000 * pow(0.06, ${p.Damp}))) / ${sr})`;
  const dL = dsp`${dampLSt.read()} + ${dampAlpha} * (${wetL} - ${dampLSt.read()})`;
  const dR = dsp`${dampRSt.read()} + ${dampAlpha} * (${wetR} - ${dampRSt.read()})`;
  dampLSt.write(dL);
  dampRSt.write(dR);
  fbLSt.write(dL);
  fbRSt.write(dR);
  return { l: dL, r: dR };
}

function traceFeedbackMatrixMode(
  ctx: ModuleTraceContext,
  inL: Expr,
  inR: Expr,
  baseHz: Expr,
  lfoPhase: Expr
): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const maxSec = 0.055;
  const rings = [0, 1, 2, 3].map((i) => allocDelayRing(ctx, `rbFdn${i}`, maxSec));
  const lpStates = [0, 1, 2, 3].map((i) => ctx.state(`rbFdnLp${i}`, 0, null));
  const dcStates = [0, 1, 2, 3].map((i) => ctx.state(`rbFdnDc${i}`, 0, null));

  const reads: Expr[] = [];
  for (let i = 0; i < 4; i++) {
    const ratio = bandRatioExpr(dsp, i, p.Spacing, p.Dispersion);
    const mod = dsp`exp2(${p.Motion} * 0.25 * sinTurns(${lfoPhase} * ${1 + i * 0.41} + ${i * 0.19}))`;
    const lineHz = dsp`clamp(${baseHz} * ${ratio} * ${mod}, 22, 3800)`;
    const lag = dsp`clamp(${sr} / ${lineHz}, 2, ${rings[i].cap - 4})`;
    reads.push(emitDelayRead(ctx, rings[i], lag, 0));
  }

  // Orthogonal Hadamard 4x4 mix blended with independent diagonal combs via Coupling
  const sumAll = dsp`(${reads[0]} + ${reads[1]} + ${reads[2]} + ${reads[3]}) * 0.5`;
  const h0 = dsp`${sumAll} - ${reads[0]}`;
  const h1 = dsp`(${reads[0]} - ${reads[1]} + ${reads[2]} - ${reads[3]}) * 0.5`;
  const h2 = dsp`(${reads[0]} + ${reads[1]} - ${reads[2]} - ${reads[3]}) * 0.5`;
  const h3 = dsp`(${reads[0]} - ${reads[1]} - ${reads[2]} + ${reads[3]}) * 0.5`;
  const hadamard = [h0, h1, h2, h3];

  const fbGain = dsp`0.12 + 0.84 * ${p.Resonance}`;
  const satDrive = dsp`1 + 4.5 * ${p.Drive} * ${p.Drive}`;
  const dampAlpha = dsp`1 - exp((-${TAU} * (15000 * pow(0.05, ${p.Damp}))) / ${sr})`;
  const dcAlpha = 1 - Math.exp((-TAU * 18) / sr);
  const inputs = [inL, inR, inL, inR];

  for (let i = 0; i < 4; i++) {
    const coupled = dsp`lerp(${reads[i]}, ${hadamard[i]}, ${p.Coupling})`;
    const prevLp = lpStates[i].read();
    const damped = dsp`${prevLp} + ${dampAlpha} * (${coupled} - ${prevLp})`;
    lpStates[i].write(damped);
    const prevDc = dcStates[i].read();
    const dc = dsp`${prevDc} + ${dcAlpha} * (${damped} - ${prevDc})`;
    dcStates[i].write(dc);
    const cleaned = dsp`${damped} - ${dc}`;
    const injected = dsp`${inputs[i]} * 0.45 + ${cleaned} * ${fbGain}`;
    const sat = dsp`tanh(${injected} * ${satDrive}) / sqrt(${satDrive})`;
    emitDelayWrite(ctx, rings[i], sat);
  }

  const outL = dsp`tanh((${reads[0]} + ${reads[2]} * 0.8 + ${reads[1]} * 0.35) * 0.72)`;
  const outR = dsp`tanh((${reads[1]} + ${reads[3]} * 0.8 + ${reads[2]} * 0.35) * 0.72)`;
  return { l: outL, r: outR };
}

function traceResbankWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr, connected } = ctx;
  const phSt = ctx.state("rbPh", 0, null);
  const rate = dsp`0.18 + 3.2 * ${p.Motion} * ${p.Motion}`;
  const ph = dsp`(${phSt.read()} + ${rate} / ${sr}) % 1`;
  phSt.write(ph);

  const pitchHz = dsp`440 * exp2((clamp(${portScalar(r.Pitch)}, 12, 108) - 69) / 12)`;
  const baseHz = connected.Pitch ? dsp`${pitchHz} * (${p.Freq} / 261.6256)` : p.Freq;

  const filt = traceFilterBankMode(ctx, inL, inR, baseHz, ph);
  const fdn = traceFeedbackMatrixMode(ctx, inL, inR, baseHz, ph);
  const isFdn = dsp`${p.Mode} > 2.5 ? 1 : 0`;
  return {
    l: dsp`${isFdn} > 0.5 ? ${fdn.l} : ${filt.l}`,
    r: dsp`${isFdn} > 0.5 ? ${fdn.r} : ${filt.r}`,
  };
}

function resbankPlot({ p, c, w, h, line }: FxPlotContext): void {
  const mode = Math.round(p.Mode);
  const isNotch = mode === 1;
  const isFdn = mode === 3;
  const freqs = [0, 1, 2, 3].map((i) => {
    const lin = 1 + i * (0.28 + 1.45 * p.Spacing);
    const warp = 2 ** (p.Dispersion * i * i * 0.22);
    return clamp(p.Freq * lin * warp, 30, 16000);
  });
  line(
    (x: number) => {
      const hz = 25 * 640 ** x;
      let val = 0;
      for (const f of freqs) {
        const dist = Math.log2(hz / f);
        const width = 0.08 + (1 - p.Resonance) * 0.22;
        val += Math.exp(-((dist / width) ** 2));
      }
      const sign = isNotch ? -1 : 1;
      const base = isNotch ? 0.34 : 0.72;
      return clamp(base - sign * 0.42 * Math.min(1.2, val * (0.55 + 0.5 * p.Resonance)), 0.08, 0.9);
    },
    isFdn ? "#ffb27a" : "#7ee8dc",
    1.8,
    !isNotch
  );
  c.font = "11px monospace";
  c.fillStyle = isFdn ? "#ffe0c2" : "#ccfaf3";
  c.fillText(`${RESBANK_MODES[mode] ?? "Peak"}  ${Math.round(p.Freq)} Hz`, 9, h - 7);
  if (p.Coupling > 0.05) {
    c.textAlign = "right";
    c.fillText(`Cpl ${Math.round(p.Coupling * 100)}%`, w - 8, h - 7);
    c.textAlign = "left";
  }
}

export const resbankModule: ModuleDefinition = makeStereoFx({
  name: "Morphing Resonator",
  color: "#7ee8dc",
  description:
    "Multi-band morphing peak/notch/band filter bank and 4-line sub-50 ms saturating feedback network. Sweep Spacing, Dispersion, Coupling and Drive for wet midrange textures.",
  extraInputs: { Pitch: ["pitch"] },
  params: {
    Mode: [0, 3, 0, "resbankMode", 1],
    Freq: [25, 4000, 320, "Hz", 0, "log"],
    Spacing: [0, 1, 0.38, "%"],
    Dispersion: [-1, 1, 0.15, ""],
    Resonance: [0, 1, 0.62, "%"],
    Coupling: [0, 1, 0.4, "%"],
    Drive: [0, 1, 0.28, "%"],
    Damp: [0, 1, 0.3, "%"],
    Motion: [0, 1, 0.18, "%"],
    Mix: [0, 1, 0.8, "%"],
  },
  withMonoOut: true,
  tailGap: 0.18,
  render: resbankPlot,
  traceWet: traceResbankWet,
});
