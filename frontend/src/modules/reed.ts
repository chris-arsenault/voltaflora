import { allocDelayRing, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { portScalar } from "./dspHelpers";
import { type FxPlotContext, TAU } from "./fxShared";

export const REED_MODES = ["Lip", "Reed"] as const;

function traceLipModel(ctx: ModuleTraceContext, mouthP: Expr, boreP: Expr, f0: Expr): Expr {
  const { dsp, p, r, sr, connected } = ctx;
  const ySt = ctx.state("rdY", 0.02, null);
  const vSt = ctx.state("rdV", 0, null);

  const tensionCv = connected.Tension ? portScalar(r.Tension) : ctx.builder.constExpr(0);
  const tension = dsp`clamp(${p.Tension} + ${tensionCv} * 0.5, 0, 1)`;
  // Lip natural frequency spans below to above bore fundamental, allowing growls and overblow jumps
  const lipHz = dsp`clamp(${f0} * exp2((${tension} - 0.45) * 2.2 + ${p.Overblow} * 1.1), 28, ${sr * 0.22})`;
  const w = dsp`${TAU} * ${lipHz} / ${sr}`;
  const damp = dsp`0.06 + (1 - ${p.Stiffness}) * 0.26`;
  const dp = dsp`${mouthP} - ${boreP}`;

  const y0 = ySt.read();
  const v0 = vSt.read();
  const eq = dsp`0.06 + 0.52 * ${p.Aperture}`;
  const stiff = dsp`1 + 2.4 * ${p.Stiffness}`;
  // Soft lip collision against closed aperture produces brassy shock harmonics
  const closed = dsp`${y0} < 0 ? -${y0} * 12 * ${stiff} : 0`;
  const accel = dsp`${w} * ${w} * (${dp} * 1.35 - (${y0} - ${eq}) * ${stiff} + ${closed}) - ${damp} * ${w} * ${v0}`;
  const v1 = dsp`clamp(${v0} + ${accel}, -1.8, 1.8)`;
  const y1 = dsp`clamp(${y0} + ${v1}, -0.35, 1.4)`;
  vSt.write(v1);
  ySt.write(y1);

  const open = dsp`max(0, ${y1})`;
  const signDp = dsp`${dp} >= 0 ? 1 : -1`;
  const flow = dsp`${open} * ${signDp} * sqrt(abs(${dp}) + 0.002)`;
  return dsp`tanh(${flow} * 2.2)`;
}

function traceSingleReed(ctx: ModuleTraceContext, mouthP: Expr, boreP: Expr): Expr {
  const { dsp, p } = ctx;
  // Open-bell reflection inverts phase in a single-reed bore, sustaining odd-harmonic oscillation
  const invBore = dsp`-${boreP}`;
  const dp = dsp`${mouthP} - ${invBore}`;
  const slope = dsp`0.65 + 1.35 * ${p.Stiffness}`;
  const offset = dsp`0.32 + 0.58 * ${p.Aperture}`;
  const refl = dsp`clamp(${offset} - ${slope} * ${dp}, -0.95, 0.95)`;
  return dsp`tanh((${invBore} * 0.85 + ${dp} * ${refl} * 1.65) * 1.35)`;
}

function traceReed(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, connected } = ctx;
  const bore = allocDelayRing(ctx, "rdBore", 0.08);
  const envSt = ctx.state("rdEnv", 0, null);
  const lpSt = ctx.state("rdLp", 0, null);
  const hpSt = ctx.state("rdHp", 0, null);
  const dcSt = ctx.state("rdDc", 0, null);
  const rngSt = ctx.state("rdRng", 0, null);

  const pitch = dsp`clamp(${portScalar(r.Pitch)} + ${p.Tune}, 12, 108)`;
  const f0 = dsp`clamp(440 * exp2((${pitch} - 69) / 12), 25, ${sr * 0.2})`;
  const overMult = dsp`1 + floor(${p.Overblow} * 2.6) * 0.5`;
  const lag = dsp`clamp(${sr} / (${f0} * ${overMult}) - 1.5, 2, ${bore.cap - 4})`;

  const gateTarget = connected.Gate
    ? dsp`${portScalar(r.Gate)} > 0 ? 1 : 0`
    : ctx.builder.constExpr(1);
  const atk = 1 - Math.exp(-1 / (sr * 0.012));
  const rel = 1 - Math.exp(-1 / (sr * 0.045));
  const envPrev = envSt.read();
  const breathEnv = dsp`${envPrev} + (${gateTarget} - ${envPrev}) * (${gateTarget} > ${envPrev} ? ${atk} : ${rel})`;
  envSt.write(breathEnv);

  const pressCv = connected.Pressure ? portScalar(r.Pressure) : ctx.builder.constExpr(0);
  const press = dsp`clamp(${p.Pressure} + ${pressCv} * 0.65, 0, 1.35) * ${breathEnv}`;
  const turb = dsp`${rngSt.noise()} * ${p.Turbulence} * 0.28 * ${breathEnv}`;
  const mouthP = dsp`${press} * 1.15 + ${turb}`;

  const boreRaw = emitDelayRead(ctx, bore, lag, 0);
  const bellAlpha = dsp`1 - exp((-${TAU} * (1100 + 7500 * ${p.Stiffness})) / ${sr})`;
  const boreLp = dsp`${lpSt.read()} + ${bellAlpha} * (${boreRaw} - ${lpSt.read()})`;
  lpSt.write(boreLp);

  const extFb = connected.Feedback ? portScalar(r.Feedback) : ctx.builder.constExpr(0);
  const boreCoupled = dsp`(${boreLp} * (0.35 + 0.58 * ${p.Coupling}) + ${extFb} * ${p.Coupling} * 0.55)`;

  const lipSig = traceLipModel(ctx, mouthP, boreCoupled, f0);
  const reedSig = traceSingleReed(ctx, mouthP, boreCoupled);
  const valve = dsp`${p.Mode} < 0.5 ? ${lipSig} : ${reedSig}`;

  // Nonlinear bore steepening (brass shock-wave effect) + register feedback
  const wave = dsp`tanh(${valve} + ${boreCoupled} * (0.48 + 0.42 * ${p.Overblow}) + 0.18 * ${p.Overblow} * ${valve} * ${valve})`;
  emitDelayWrite(ctx, bore, wave);

  // Bell radiation high-pass emphasis gives characteristic brassy midrange bark
  const hpAlpha = 1 - Math.exp((-TAU * 180) / sr);
  const hpState = dsp`${hpSt.read()} + ${hpAlpha} * (${wave} - ${hpSt.read()})`;
  hpSt.write(hpState);
  const radiated = dsp`(${wave} - ${hpState} * 0.62) * 1.15`;

  const dcAlpha = 1 - Math.exp((-TAU * 20) / sr);
  const dc = dsp`${dcSt.read()} + ${dcAlpha} * (${radiated} - ${dcSt.read()})`;
  dcSt.write(dc);

  ctx.setOutput("Lip", dsp`tanh(${valve})`);
  ctx.setOutput("Out", dsp`tanh((${radiated} - ${dc}) * 0.92)`);
}

function reedPlot({ p, c, h, line }: FxPlotContext): void {
  const mode = Math.round(p.Mode);
  const k = 1 + p.Stiffness * 3 + p.Overblow * 2.5;
  line(
    (x: number) => {
      const ph = x * TAU;
      const base = Math.sin(ph) + 0.45 * p.Pressure * Math.sin(2 * ph + p.Aperture * 1.5);
      const brass = Math.tanh(base * k) - 0.18 * p.Overblow * Math.cos(3 * ph);
      return 0.5 - 0.34 * brass;
    },
    "#f7b47c",
    1.8
  );
  c.font = "11px monospace";
  c.fillStyle = "#ffe0c2";
  c.fillText(`${REED_MODES[mode] ?? "Lip"}  P ${Math.round(p.Pressure * 100)}%`, 9, h - 7);
}

export const reedModule: ModuleDefinition = {
  name: "Nonlinear Reed",
  color: "#f7b47c",
  pitched: true,
  defaults: { Pitch: 53 },
  description:
    "Physically inspired vibrating lip/brass and single-reed oscillator coupled to an acoustic bore. Push Pressure, Tension and Overblow past stability for brassy barks, growls and split tones.",
  inputs: {
    Pitch: ["pitch"],
    Gate: ["gate", "trigger"],
    Pressure: ["cv", "velocity"],
    Tension: ["cv"],
    Feedback: ["audio"],
  },
  outputs: { Out: "audio", Lip: "audio" },
  params: {
    Tune: [-24, 24, 0, "st"],
    Mode: [0, 1, 0, "reedMode", 1],
    Pressure: [0, 1, 0.58, "%"],
    Tension: [0, 1, 0.48, "%"],
    Aperture: [0, 1, 0.42, "%"],
    Stiffness: [0, 1, 0.35, "%"],
    Overblow: [0, 1, 0.3, "%"],
    Turbulence: [0, 1, 0.16, "%"],
    Coupling: [0, 1, 0.68, "%"],
  },
  render: reedPlot,
  trace: traceReed,
};
