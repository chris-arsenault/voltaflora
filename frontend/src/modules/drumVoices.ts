// Continuous-energy drum and cymbal synthesizers with physical roll/ratchet response.

import { emitBiquad } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { portScalar } from "./dspHelpers";
import { traceBiquadHighpassCoeffs, traceTickBiquadCoeffs } from "./fxShared";

const unit = (v = 0) => [0, 1, v, "%"];
const drumInputs = {
  Trigger: ["trigger", "gate"],
  Pitch: ["pitch"],
  Velocity: ["velocity", "cv"],
};
const drumDefaults = { Pitch: 36, Velocity: 1 };

interface RollExcitation {
  readonly edge: Expr;
  readonly vel: Expr;
  readonly roll: Expr;
  readonly effRoll: Expr;
  readonly strikeRoll: Expr;
  readonly strikeHand: Expr;
}

function traceRollExcitation(
  ctx: ModuleTraceContext,
  prefix: string,
  tauSec: number
): RollExcitation {
  const { dsp, p, r, sr } = ctx;
  const highSt = ctx.state(`${prefix}High`, 0);
  const velSt = ctx.state(`${prefix}Vel`, 0);
  const rollSt = ctx.state(`${prefix}Roll`, 0, null);
  const handSt = ctx.state(`${prefix}Hand`, 1, null);
  const sRollSt = ctx.state(`${prefix}SRoll`, 0, null);
  const sHandSt = ctx.state(`${prefix}SHand`, 1, null);

  const high = dsp`${portScalar(r.Trigger)} > 0 ? 1 : 0`;
  const edge = dsp`${high} > 0.5 ? (${highSt.read()} < 0.5 ? 1 : 0) : 0`;
  highSt.write(high);

  const inVel = dsp`clamp(${portScalar(r.Velocity)}, 0, 1)`;
  const vel = dsp`${edge} > 0.5 ? ${inVel} : ${velSt.read()}`;
  velSt.write(vel);

  const priorRoll = rollSt.read();
  const effRoll = dsp`clamp(${priorRoll} * ${p.Roll}, 0, 1)`;
  const rollDecay = Math.exp(-1 / (sr * tauSec));
  const nextRoll = dsp`${edge} > 0.5 ? min(1.35, ${priorRoll} + 0.4 * (0.4 + 0.6 * ${inVel})) : ${priorRoll} * ${rollDecay}`;
  rollSt.write(nextRoll);

  const nextHand = dsp`${edge} > 0.5 ? (${handSt.read()} >= 0 ? -1 : 1) : ${handSt.read()}`;
  handSt.write(nextHand);

  const strikeRoll = dsp`${edge} > 0.5 ? ${effRoll} : ${sRollSt.read()}`;
  const strikeHand = dsp`${edge} > 0.5 ? ${nextHand} : ${sHandSt.read()}`;
  sRollSt.write(strikeRoll);
  sHandSt.write(strikeHand);

  return { edge, vel, roll: nextRoll, effRoll, strikeRoll, strikeHand };
}

function traceKick(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ex = traceRollExcitation(ctx, "k", 0.16);
  const ageSt = ctx.state("age", 3);
  const envSt = ctx.state("env", 0, null);
  const phaseSt = ctx.state("phase", 0);

  const t = dsp`${ex.edge} > 0.5 ? 0 : ${ageSt.read()}`;
  const prevEnv = envSt.read();
  const reEnv = dsp`min(1.25, ${prevEnv} * 0.35 * ${p.Roll} + ${ex.vel} * (1 - 0.15 * ${ex.effRoll}))`;
  const env0 = dsp`${ex.edge} > 0.5 ? ${reEnv} : ${prevEnv}`;
  const active = dsp`${env0} > 0.0001 ? 1 : 0`;

  const decaySec = dsp`max(0.01, ${p.Decay} / 1000) / (1 + 0.38 * ${ex.strikeRoll})`;
  const envDecay = dsp`exp(-4.5 / (${sr} * ${decaySec}))`;
  envSt.write(dsp`${active} > 0.5 ? ${env0} * ${envDecay} : 0`);
  ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 3`);

  const keepPhase = dsp`${p.Roll} > 0.01 ? (${prevEnv} > 0.005 ? 1 : 0) : 0`;
  const ph0 = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phaseSt.read()} : 0) : ${phaseSt.read()}`;
  const sweep = dsp`${p.Sweep} > 0 ? (${t} < 0.28 ? ${p.Sweep} * exp(-70 * ${t}) : 0) : 0`;
  const semi = dsp`${portScalar(r.Pitch)} - 36 + ${p.Tune} + ${sweep} + 0.5 * ${ex.strikeRoll} + 0.08 * ${ex.strikeHand} * ${ex.strikeRoll}`;
  const instHz = dsp`(48 + 90 * exp(-45 * ${t})) * exp2(${semi} / 12)`;
  const nextPh = dsp`${active} > 0.5 ? (${ph0} + min(0.45, ${instHz} / ${sr})) % 1 : ${ph0}`;
  phaseSt.write(nextPh);

  const body = dsp`sinTurns(${nextPh}) * ${env0}`;
  ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(${p.Drive} * ${body}) : 0`);
}

function traceSnare(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ex = traceRollExcitation(ctx, "sn", 0.17);
  const ageSt = ctx.state("age", 3);
  const shellSt = ctx.state("shell", 0, null);
  const wireSt = ctx.state("wire", 0, null);
  const phaseSt = ctx.state("phase", 0);
  const lpSt = ctx.state("wireLp", 0, null);
  const rngSt = ctx.state("drmRng", 0, null);

  const t = dsp`${ex.edge} > 0.5 ? 0 : ${ageSt.read()}`;
  const prevShell = shellSt.read();
  const prevWire = wireSt.read();
  const reShell = dsp`min(1.3, ${prevShell} * 0.45 * ${p.Roll} + ${ex.vel} * (1 - 0.25 * ${ex.effRoll}))`;
  const reWire = dsp`min(1.45, ${prevWire} * (0.45 + 0.45 * ${p.Roll}) + ${ex.vel} * (0.85 + 0.35 * ${ex.effRoll}))`;
  const shell = dsp`${ex.edge} > 0.5 ? ${reShell} : ${prevShell}`;
  const wire = dsp`${ex.edge} > 0.5 ? ${reWire} : ${prevWire}`;
  const active = dsp`max(${shell}, ${wire}) > 0.0001 ? 1 : 0`;

  const decaySec = dsp`max(0.01, ${p.Decay} / 1000)`;
  const shellDec = dsp`exp(-4.6 / (${sr} * ${decaySec}))`;
  const wireDec = dsp`exp(-4.6 / (${sr} * ${decaySec} * (1 + 0.45 * ${ex.strikeRoll})))`;
  shellSt.write(dsp`${active} > 0.5 ? ${shell} * ${shellDec} : 0`);
  wireSt.write(dsp`${active} > 0.5 ? ${wire} * ${wireDec} : 0`);
  ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 3`);

  const keepPhase = dsp`${p.Roll} > 0.01 ? (${prevShell} > 0.005 ? 1 : 0) : 0`;
  const ph0 = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phaseSt.read()} : 0) : ${phaseSt.read()}`;
  const sweep = dsp`${p.Sweep} > 0 ? (${t} < 0.28 ? ${p.Sweep} * exp(-70 * ${t}) : 0) : 0`;
  const semi = dsp`${portScalar(r.Pitch)} - 36 + ${p.Tune} + ${sweep} + 0.65 * ${ex.strikeRoll} + 0.14 * ${ex.strikeHand} * ${ex.strikeRoll}`;
  const nextPh = dsp`${active} > 0.5 ? (${ph0} + min(0.45, (185 * exp2(${semi} / 12)) / ${sr})) % 1 : ${ph0}`;
  phaseSt.write(nextPh);

  const noise = rngSt.noise();
  const nextLp = dsp`${lpSt.read()} + 0.24 * (${noise} - ${lpSt.read()})`;
  lpSt.write(nextLp);
  const hp = dsp`${noise} - ${nextLp}`;
  const toneMix = dsp`clamp(0.35 * ${ex.strikeRoll} + 0.12 * ${ex.strikeHand} * ${ex.strikeRoll}, 0, 0.75)`;
  const wireSig = dsp`lerp(${noise}, ${hp} * 1.18, ${toneMix})`;
  const buzzAmt = dsp`clamp(${ex.roll} * ${p.Roll}, 0, 1)`;
  const buzz = dsp`0.24 * ${buzzAmt} * ${buzzAmt} * ${wire} * ${hp}`;
  const raw = dsp`0.7 * ${wireSig} * ${wire} + 0.27 * sinTurns(${nextPh}) * ${shell} + ${buzz}`;
  ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(${p.Drive} * ${raw}) : 0`);
}

function traceMetal(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ex = traceRollExcitation(ctx, "mt", 0.16);
  const ageSt = ctx.state("age", 3);
  const envSt = ctx.state("env", 0, null);
  const phASt = ctx.state("phA", 0, null);
  const phBSt = ctx.state("phB", 0, null);
  const rngSt = ctx.state("drmRng", 0, null);

  const t = dsp`${ex.edge} > 0.5 ? 0 : ${ageSt.read()}`;
  const prevEnv = envSt.read();
  const reEnv = dsp`min(1.35, ${prevEnv} * (0.4 + 0.5 * ${p.Roll}) + ${ex.vel} * (1 - 0.2 * ${ex.effRoll}))`;
  const env0 = dsp`${ex.edge} > 0.5 ? ${reEnv} : ${prevEnv}`;
  const active = dsp`${env0} > 0.0001 ? 1 : 0`;

  const decaySec = dsp`max(0.01, ${p.Decay} / 1000) * (1 + 0.75 * ${ex.strikeRoll})`;
  const envDec = dsp`exp(-4.95 / (${sr} * ${decaySec}))`;
  envSt.write(dsp`${active} > 0.5 ? ${env0} * ${envDec} : 0`);
  ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 3`);

  const keepPhase = dsp`${p.Roll} > 0.01 ? 1 : 0`;
  const a0 = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phASt.read()} : 0) : ${phASt.read()}`;
  const b0 = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phBSt.read()} : 0) : ${phBSt.read()}`;
  const sweep = dsp`${p.Sweep} > 0 ? (${t} < 0.28 ? ${p.Sweep} * exp(-70 * ${t}) : 0) : 0`;
  const semi = dsp`${portScalar(r.Pitch)} - 36 + ${p.Tune} + ${sweep} + 0.18 * ${ex.strikeHand} * ${ex.strikeRoll}`;
  const mult = dsp`exp2(${semi} / 12)`;
  const nextA = dsp`${active} > 0.5 ? (${a0} + min(0.45, (3107 * ${mult}) / ${sr})) % 1 : ${a0}`;
  const nextB = dsp`${active} > 0.5 ? (${b0} + min(0.45, (4397 * ${mult}) / ${sr})) % 1 : ${b0}`;
  phASt.write(nextA);
  phBSt.write(nextB);

  const prod = dsp`sinTurns(${nextA}) * sinTurns(${nextB})`;
  const sgn = dsp`${prod} > 0 ? 1 : (${prod} < 0 ? -1 : 0)`;
  const noise = rngSt.noise();
  const raw = dsp`((0.29 + 0.14 * ${ex.strikeRoll}) * ${noise} + (0.08 + 0.06 * ${ex.strikeRoll}) * ${sgn}) * ${env0}`;
  ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(${p.Drive} * ${raw}) : 0`);
}

const CRASH_RATIOS = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0] as const;

function traceCrash(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ex = traceRollExcitation(ctx, "cr", 0.32);
  const ageSt = ctx.state("crAge", 12);
  const plateSt = ctx.state("crPlate", 0, null);
  const rampSt = ctx.state("crRamp", 0, null);
  const rngSt = ctx.state("crRng", 0, null);
  const phases = CRASH_RATIOS.map((_, i) => ctx.state(`crPh${i}`, 0, null));

  const hpCf = traceTickBiquadCoeffs(ctx, "crHp", [p.Tone], () => {
    const hz = dsp`clamp(900 * pow(8, ${p.Tone}), 250, ${sr * 0.44})`;
    return traceBiquadHighpassCoeffs(dsp, sr, hz, 0.85);
  });

  const t = dsp`${ex.edge} > 0.5 ? 0 : ${ageSt.read()}`;
  const swellSec = dsp`${p.Swell} / 1000`;
  const decaySec = dsp`max(0.02, ${p.Decay} / 1000)`;
  const hasSwell = dsp`${swellSec} > 0.002 ? 1 : 0`;

  const prevPlate = plateSt.read();
  const rePlate = dsp`min(1.5, ${prevPlate} * (0.35 + 0.6 * ${p.Roll}) + ${ex.vel} * (1 - 0.35 * ${ex.effRoll}))`;
  const hitPlate = dsp`${ex.edge} > 0.5 ? ${rePlate} : ${prevPlate}`;
  const plateDec = dsp`exp(-5.2 / (${sr} * ${decaySec}))`;
  const nextPlate = dsp`${hasSwell} > 0.5 ? 0 : (${hitPlate} > 0.0001 ? ${hitPlate} * ${plateDec} : 0)`;
  plateSt.write(nextPlate);

  const atkSec = dsp`0.001 + 0.009 * ${ex.strikeRoll}`;
  const carryRamp = dsp`${p.Roll} > 0.01 ? min(1, ${prevPlate} / max(0.05, ${rePlate})) : 0`;
  const ramp0 = dsp`${ex.edge} > 0.5 ? ${carryRamp} : ${rampSt.read()}`;
  const ramp = dsp`min(1, ${ramp0} + 1 / max(1, ${sr} * ${atkSec}))`;
  rampSt.write(ramp);

  const maxDur = dsp`${swellSec} + ${decaySec} * 1.45`;
  const active = dsp`${hasSwell} > 0.5 ? (${t} < ${maxDur} ? 1 : 0) : (${hitPlate} > 0.0001 ? 1 : 0)`;
  ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 12`);

  const keepPhase = dsp`${p.Roll} > 0.01 ? 1 : 0`;
  const pitchMult = dsp`exp2((${portScalar(r.Pitch)} - 36 + ${p.Tune} + 0.16 * ${ex.strikeHand} * ${ex.strikeRoll}) / 12)`;
  let metalSum: Expr = ctx.builder.constExpr(0);
  for (let i = 0; i < CRASH_RATIOS.length; i++) {
    const phSt = phases[i];
    const base = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phSt.read()} : 0) : ${phSt.read()}`;
    const inc = dsp`min(0.45, (${CRASH_RATIOS[i]} * ${pitchMult}) / ${sr})`;
    const nextPh = dsp`${active} > 0.5 ? (${base} + ${inc}) % 1 : ${base}`;
    phSt.write(nextPh);
    const sq = dsp`${nextPh} < 0.5 ? 1 : -1`;
    metalSum = i === 0 ? sq : dsp`${metalSum} + ${sq}`;
  }
  const metal = dsp`${metalSum} / 6`;
  const noise = rngSt.noise();
  const bloom = dsp`clamp(${hitPlate} * ${ex.roll} * ${p.Roll}, 0, 1)`;
  const effShimmer = dsp`clamp(${p.Shimmer} + 0.35 * ${bloom}, 0, 1)`;
  const raw = dsp`lerp(${noise} * 0.85, ${metal} * 0.8 + ${noise} * 0.45, ${effShimmer})`;
  const filtered = emitBiquad(ctx, "crHpBq", raw, hpCf);

  const swellU = dsp`clamp(${t} / max(0.002, ${swellSec}), 0, 1)`;
  const swellEnv = dsp`(${t} < ${swellSec} ? ${swellU} * ${swellU} * ${swellU} : exp((-5.2 * (${t} - ${swellSec})) / ${decaySec})) * ${ex.vel}`;
  const hitEnv = dsp`${hitPlate} * ${ramp}`;
  const env = dsp`${hasSwell} > 0.5 ? ${swellEnv} : ${hitEnv}`;

  ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(1.4 * ${filtered} * ${env}) : 0`);
}

function makeDrumDef(name: string, defaultDecay: number, trace: (ctx: ModuleTraceContext) => void) {
  return {
    name,
    color: "#ffb486",
    description:
      "Triggered percussion voice with pitch sweep, decay, and continuous roll/ratchet energy response.",
    inputs: drumInputs,
    outputs: { Out: "audio" },
    defaults: drumDefaults,
    pitched: true,
    params: {
      Tune: [-24, 24, 0, "st"],
      Decay: [10, 1500, defaultDecay, "ms"],
      Sweep: [0, 36, 0, "st"],
      Drive: [1, 8, 1, "×"],
      Roll: unit(0.7),
    },
    trace,
  };
}

export const kick = makeDrumDef("Kick", 450, traceKick);
export const snare = makeDrumDef("Snare", 270, traceSnare);
export const metal = makeDrumDef("Metal", 150, traceMetal);

export const crash = {
  name: "Crash / Swell",
  color: "#ffb486",
  description:
    "Metallic cymbal crash and reverse-swell riser. Raise Swell to sweep noise and shimmer into a peak; Roll blooms repeated strikes into a continuous wash.",
  inputs: drumInputs,
  outputs: { Out: "audio" },
  defaults: drumDefaults,
  pitched: true,
  params: {
    Tune: [-24, 24, 0, "st"],
    Decay: [80, 5000, 1400, "ms", 0, "log"],
    Swell: [0, 2000, 0, "ms"],
    Shimmer: unit(0.55),
    Tone: unit(0.65),
    Roll: unit(0.7),
  },
  trace: traceCrash,
};
