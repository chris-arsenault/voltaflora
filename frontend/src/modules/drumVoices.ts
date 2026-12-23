// Drum and cymbal synthesizers. A stroke on a voice that still rings gets its own attack,
// damps part of the ringing, and differs from the stroke before it.

import { REDUCE_MAX, REDUCE_SUM } from "../audio/wasmAbi";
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

interface StrokeSpec {
  /** Seconds for the sense of an ongoing roll to fade. */
  readonly memory: number;
  /** Share of the ringing sound the stick absorbs. */
  readonly damping: number;
  /** How far the body settles below the attack. */
  readonly dip: number;
  /** Extra attack level over a loud bed. */
  readonly lift: number;
  /** Seconds the body takes to come back after the stroke. */
  readonly recovery: number;
  /** Seconds the attack takes to settle into the body. */
  readonly attack: number;
}

interface Stroke {
  readonly edge: Expr;
  readonly vel: Expr;
  /** Seconds since the last stroke. */
  readonly t: Expr;
  /** Roll amount latched at the stroke: 0 for an isolated hit. */
  readonly amount: Expr;
  /** Alternating hand with random variation, about -1.4..1.4, scaled by amount. */
  readonly hand: Expr;
  /** Share of this voice's ringing energy that survives its own stroke. */
  readonly kept: Expr;
  /** Share that survives a stroke played by another voice of the same drum. */
  readonly absorbed: Expr;
  /**
   * Shapes a level into this stroke: natural onset, emphasis, then a body that sits back and
   * recovers. Follows it without steps while the voice still rings.
   */
  readonly drive: (tag: string, level: Expr) => Expr;
  /** Short stick-contact envelope, present only over a ringing body. */
  readonly stick: Expr;
}

const STICK_TAU = 0.007;
const STICK_RISE = 0.0015;
const EMPHASIS_RISE = 0.0025;

/**
 * `ringing` is the voice's level just before this sample. Pads alternate voices, so the
 * drum's loudness, stroke density, and hands are shared: all voices are one instrument.
 */
function traceStroke(
  ctx: ModuleTraceContext,
  prefix: string,
  ringing: Expr,
  spec: StrokeSpec
): Stroke {
  const { dsp, p, r, sr } = ctx;
  const highSt = ctx.state(`${prefix}High`, 0);
  const velSt = ctx.state(`${prefix}Vel`, 0);
  const densitySt = ctx.sharedState(`${prefix}Roll`, 0, null);
  const sideSt = ctx.sharedState(`${prefix}Hand`, 1, null);
  const amountSt = ctx.sharedState(`${prefix}SRoll`, 0, null);
  const maskedSt = ctx.sharedState(`${prefix}Masked`, 0, null);
  const ageSt = ctx.state(`${prefix}StrokeAge`, 9, null);
  const jitterSt = ctx.sharedState(`${prefix}Jitter`, 0, null);

  const high = dsp`${portScalar(r.Trigger)} > 0 ? 1 : 0`;
  const edge = dsp`${high} > 0.5 ? (${highSt.read()} < 0.5 ? 1 : 0) : 0`;
  highSt.write(high);

  const inVel = dsp`clamp(${portScalar(r.Velocity)}, 0, 1)`;
  const vel = dsp`${edge} > 0.5 ? ${inVel} : ${velSt.read()}`;
  velSt.write(vel);

  const across = (x: Expr, method: number) => (ctx.poly ? ctx.reduceVoices(x, method) : x);
  const struck = across(edge, REDUCE_MAX);
  const strength = across(dsp`${edge} * ${inVel}`, REDUCE_MAX);
  const bed = across(ringing, REDUCE_SUM);

  const prior = densitySt.read();
  const amount = dsp`${struck} > 0.5 ? ${across(p.Roll, REDUCE_MAX)} * ${prior} / (${prior} + 0.12) : ${amountSt.read()}`;
  amountSt.write(amount);
  const density = dsp`${struck} > 0.5 ? min(1.35, ${prior} + 0.38 * (0.4 + 0.6 * ${strength})) : ${prior} * ${Math.exp(-1 / (sr * spec.memory))}`;
  densitySt.write(density);

  const maskedNow = dsp`${struck} > 0.5 ? min(1, 2 * ${amount} * ${bed} / (${bed} + 0.5 * ${strength} + 0.000001)) : ${maskedSt.read()}`;
  maskedSt.write(maskedNow);
  const side = dsp`${struck} > 0.5 ? 0 - ${sideSt.read()} : ${sideSt.read()}`;
  sideSt.write(side);
  const jitter = jitterSt.noise();

  // Each voice holds the character of its own latest stroke.
  const hold = (tag: string, x: Expr) => {
    const st = ctx.state(`${prefix}${tag}`, 0, null);
    const held = dsp`${edge} > 0.5 ? ${x} : ${st.read()}`;
    st.write(held);
    return held;
  };
  const ownAmount = hold("OwnAmount", amount);
  const masked = hold("OwnMasked", maskedNow);
  const hand = hold("OwnHand", dsp`${amount} * (${side} + 0.4 * ${jitter})`);

  const t = dsp`${edge} > 0.5 ? 0 : ${ageSt.read()}`;
  ageSt.write(dsp`min(20, ${t} + ${1 / sr})`);

  const settle = dsp`exp(${-1 / spec.attack} * ${t})`;
  const body = dsp`1 - ${spec.dip} * ${masked} * exp(${-1 / spec.recovery} * ${t}) * (1 - ${settle})`;
  const emphasis = dsp`${spec.lift} * ${masked} * (${settle} - exp(${-1 / EMPHASIS_RISE} * ${t}))`;
  // A stroke on a moving head pushes it to the new level; only a resting head starts at once.
  const glide = dsp`lerp(1, ${1 - Math.exp(-1 / (sr * 0.0012))}, min(1, 8 * ${masked}))`;
  const shape = dsp`(${body} + ${emphasis}) * (1 + 0.09 * ${hand})`;
  const drive = (tag: string, level: Expr) => {
    const st = ctx.state(`${prefix}${tag}`, 0, null);
    const next = dsp`${st.read()} + ${glide} * (${level} * ${shape} - ${st.read()})`;
    st.write(next);
    return next;
  };
  return {
    edge,
    vel,
    t,
    amount: ownAmount,
    hand,
    kept: dsp`1 - ${spec.damping} * ${amount}`,
    absorbed: dsp`${struck} > 0.5 ? (${edge} > 0.5 ? 1 : 1 - ${spec.damping} * ${amount}) : 1`,
    drive,
    stick: dsp`${masked} * ${vel} * (1 - exp(${-1 / STICK_RISE} * ${t})) * exp(${-1 / STICK_TAU} * ${t})`,
  };
}

function traceKick(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ageSt = ctx.state("age", 3);
  const envSt = ctx.state("env", 0, null);
  const phaseSt = ctx.state("phase", 0);
  const clickSt = ctx.state("kClick", 0, null);

  const prevEnv = envSt.read();
  const ex = traceStroke(ctx, "k", prevEnv, {
    memory: 0.18,
    recovery: 0.12,
    damping: 0.7,
    dip: 0.6,
    lift: 0.25,
    attack: 0.02,
  });
  const t = dsp`${ex.edge} > 0.5 ? 0 : ${ageSt.read()}`;
  const reEnv = dsp`min(1.25, ${prevEnv} * ${p.Roll} * ${ex.kept} * 0.6 + ${ex.vel})`;
  const env0 = dsp`${ex.edge} > 0.5 ? ${reEnv} : ${prevEnv} * ${ex.absorbed}`;
  const active = dsp`${env0} > 0.0001 ? 1 : 0`;

  const decaySec = dsp`max(0.01, ${p.Decay} / 1000) / (1 + 0.38 * ${ex.amount})`;
  const envDecay = dsp`exp(-4.5 / (${sr} * ${decaySec}))`;
  envSt.write(dsp`${active} > 0.5 ? ${env0} * ${envDecay} : 0`);
  ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 3`);

  const keepPhase = dsp`${p.Roll} > 0.01 ? (${prevEnv} > 0.005 ? 1 : 0) : 0`;
  const ph0 = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phaseSt.read()} : 0) : ${phaseSt.read()}`;
  const sweep = dsp`${p.Sweep} > 0 ? (${t} < 0.28 ? ${p.Sweep} * exp(-70 * ${t}) : 0) : 0`;
  const semi = dsp`${portScalar(r.Pitch)} - 36 + ${p.Tune} + ${sweep} + 0.4 * ${ex.amount} + 0.15 * ${ex.hand}`;
  const instHz = dsp`(48 + 90 * exp(-45 * ${t})) * exp2(${semi} / 12)`;
  const nextPh = dsp`${active} > 0.5 ? (${ph0} + min(0.45, ${instHz} / ${sr})) % 1 : ${ph0}`;
  phaseSt.write(nextPh);

  const thumpSt = ctx.state("kThump", 0, null);
  const thump = dsp`${thumpSt.read()} + 0.12 * (${clickSt.noise()} - ${thumpSt.read()})`;
  thumpSt.write(thump);
  const beater = dsp`0.35 * ${thump} * ${ex.stick}`;
  const body = dsp`sinTurns(${nextPh}) * ${ex.drive("Level", env0)} + ${beater}`;
  ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(${p.Drive} * ${body}) : 0`);
}

function traceSnare(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ageSt = ctx.state("age", 3);
  const shellSt = ctx.state("shell", 0, null);
  const wireSt = ctx.state("wire", 0, null);
  const phaseSt = ctx.state("phase", 0);
  const lpSt = ctx.state("wireLp", 0, null);
  const rngSt = ctx.state("drmRng", 0, null);

  const prevShell = shellSt.read();
  const prevWire = wireSt.read();
  const ex = traceStroke(ctx, "sn", dsp`max(${prevShell}, ${prevWire})`, {
    memory: 0.18,
    recovery: 0.12,
    damping: 0.6,
    dip: 0.65,
    lift: 0.7,
    attack: 0.015,
  });
  const t = dsp`${ex.edge} > 0.5 ? 0 : ${ageSt.read()}`;
  const reShell = dsp`min(1.3, ${prevShell} * ${p.Roll} * ${ex.kept} * 0.6 + ${ex.vel})`;
  const reWire = dsp`min(1.3, ${prevWire} * ${p.Roll} * ${ex.kept} * 0.6 + 0.85 * ${ex.vel})`;
  const shell = dsp`${ex.edge} > 0.5 ? ${reShell} : ${prevShell} * ${ex.absorbed}`;
  const wire = dsp`${ex.edge} > 0.5 ? ${reWire} : ${prevWire} * ${ex.absorbed}`;
  const active = dsp`max(${shell}, ${wire}) > 0.0001 ? 1 : 0`;

  const decaySec = dsp`max(0.01, ${p.Decay} / 1000)`;
  const shellDec = dsp`exp(-4.6 / (${sr} * ${decaySec}))`;
  const wireDec = dsp`exp(-4.6 / (${sr} * ${decaySec}))`;
  shellSt.write(dsp`${active} > 0.5 ? ${shell} * ${shellDec} : 0`);
  wireSt.write(dsp`${active} > 0.5 ? ${wire} * ${wireDec} : 0`);
  ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 3`);

  const keepPhase = dsp`${p.Roll} > 0.01 ? (${prevShell} > 0.005 ? 1 : 0) : 0`;
  const ph0 = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phaseSt.read()} : 0) : ${phaseSt.read()}`;
  const sweep = dsp`${p.Sweep} > 0 ? (${t} < 0.28 ? ${p.Sweep} * exp(-70 * ${t}) : 0) : 0`;
  const semi = dsp`${portScalar(r.Pitch)} - 36 + ${p.Tune} + ${sweep} + 0.5 * ${ex.amount} + 0.35 * ${ex.hand}`;
  const nextPh = dsp`${active} > 0.5 ? (${ph0} + min(0.45, (185 * exp2(${semi} / 12)) / ${sr})) % 1 : ${ph0}`;
  phaseSt.write(nextPh);

  const noise = rngSt.noise();
  const nextLp = dsp`${lpSt.read()} + 0.24 * (${noise} - ${lpSt.read()})`;
  lpSt.write(nextLp);
  const hp = dsp`${noise} - ${nextLp}`;
  // One hand lands nearer the rim: brighter wires and a stronger upper head mode.
  const toneMix = dsp`clamp(0.3 * ${ex.amount} + 0.25 * ${ex.hand}, 0, 0.75)`;
  const wireSig = dsp`lerp(${noise}, ${hp} * 1.3, ${toneMix})`;
  const rim = dsp`sinTurns(${t} * 185 * 1.59) * (0.5 + 0.3 * ${ex.hand})`;
  const crack = dsp`(0.3 * ${hp} + 0.6 * ${rim}) * ${ex.stick}`;
  const body = dsp`0.7 * ${wireSig} * ${ex.drive("WireLevel", wire)} + 0.27 * sinTurns(${nextPh}) * ${ex.drive("ShellLevel", shell)}`;
  const raw = dsp`${body} + ${crack}`;
  ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(${p.Drive} * ${raw}) : 0`);
}

function traceMetal(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ageSt = ctx.state("age", 3);
  const envSt = ctx.state("env", 0, null);
  const phASt = ctx.state("phA", 0, null);
  const phBSt = ctx.state("phB", 0, null);
  const rngSt = ctx.state("drmRng", 0, null);

  const prevEnv = envSt.read();
  const ex = traceStroke(ctx, "mt", prevEnv, {
    memory: 0.18,
    recovery: 0.12,
    damping: 0.5,
    dip: 0.65,
    lift: 0.6,
    attack: 0.013,
  });
  const t = dsp`${ex.edge} > 0.5 ? 0 : ${ageSt.read()}`;
  const reEnv = dsp`min(1.35, ${prevEnv} * ${p.Roll} * ${ex.kept} * 0.7 + ${ex.vel})`;
  const env0 = dsp`${ex.edge} > 0.5 ? ${reEnv} : ${prevEnv} * ${ex.absorbed}`;
  const active = dsp`${env0} > 0.0001 ? 1 : 0`;

  const decaySec = dsp`max(0.01, ${p.Decay} / 1000) * (1 + 0.4 * ${ex.amount})`;
  const envDec = dsp`exp(-4.95 / (${sr} * ${decaySec}))`;
  envSt.write(dsp`${active} > 0.5 ? ${env0} * ${envDec} : 0`);
  ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 3`);

  const keepPhase = dsp`${p.Roll} > 0.01 ? 1 : 0`;
  const a0 = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phASt.read()} : 0) : ${phASt.read()}`;
  const b0 = dsp`${ex.edge} > 0.5 ? (${keepPhase} > 0.5 ? ${phBSt.read()} : 0) : ${phBSt.read()}`;
  const sweep = dsp`${p.Sweep} > 0 ? (${t} < 0.28 ? ${p.Sweep} * exp(-70 * ${t}) : 0) : 0`;
  const semi = dsp`${portScalar(r.Pitch)} - 36 + ${p.Tune} + ${sweep} + 0.4 * ${ex.hand}`;
  const mult = dsp`exp2(${semi} / 12)`;
  const nextA = dsp`${active} > 0.5 ? (${a0} + min(0.45, (3107 * ${mult}) / ${sr})) % 1 : ${a0}`;
  const nextB = dsp`${active} > 0.5 ? (${b0} + min(0.45, (4397 * ${mult}) / ${sr})) % 1 : ${b0}`;
  phASt.write(nextA);
  phBSt.write(nextB);

  const prod = dsp`sinTurns(${nextA}) * sinTurns(${nextB})`;
  const sgn = dsp`${prod} > 0 ? 1 : (${prod} < 0 ? -1 : 0)`;
  const noise = rngSt.noise();
  const raw = dsp`(0.29 * ${noise} + (0.08 + 0.06 * ${ex.amount} + 0.05 * ${ex.hand}) * ${sgn}) * ${ex.drive("Level", env0)}`;
  ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(${p.Drive} * ${raw}) : 0`);
}

const CRASH_RATIOS = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0] as const;

function traceCrash(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ageSt = ctx.state("crAge", 12);
  const plateSt = ctx.state("crPlate", 0, null);
  const rampSt = ctx.state("crRamp", 0, null);
  const rngSt = ctx.state("crRng", 0, null);
  const phases = CRASH_RATIOS.map((_, i) => ctx.state(`crPh${i}`, 0, null));

  const hpCf = traceTickBiquadCoeffs(ctx, "crHp", [p.Tone], () => {
    const hz = dsp`clamp(900 * pow(8, ${p.Tone}), 250, ${sr * 0.44})`;
    return traceBiquadHighpassCoeffs(dsp, sr, hz, 0.85);
  });

  const prevPlate = plateSt.read();
  const ex = traceStroke(ctx, "cr", prevPlate, {
    memory: 0.24,
    recovery: 0.25,
    damping: 0.4,
    dip: 0.85,
    lift: 1,
    attack: 0.015,
  });
  const t = dsp`${ex.edge} > 0.5 ? 0 : ${ageSt.read()}`;
  const swellSec = dsp`${p.Swell} / 1000`;
  const decaySec = dsp`max(0.02, ${p.Decay} / 1000)`;
  const hasSwell = dsp`${swellSec} > 0.002 ? 1 : 0`;

  const rePlate = dsp`min(1.4, ${prevPlate} * ${p.Roll} * ${ex.kept} + ${ex.vel})`;
  const hitPlate = dsp`${ex.edge} > 0.5 ? ${rePlate} : ${prevPlate} * ${ex.absorbed}`;
  const plateDec = dsp`exp(-5.2 / (${sr} * ${decaySec}))`;
  const nextPlate = dsp`${hasSwell} > 0.5 ? 0 : (${hitPlate} > 0.0001 ? ${hitPlate} * ${plateDec} : 0)`;
  plateSt.write(nextPlate);

  const carryRamp = dsp`${p.Roll} > 0.01 ? min(1, ${prevPlate} / max(0.05, ${rePlate})) : 0`;
  const ramp0 = dsp`${ex.edge} > 0.5 ? ${carryRamp} : ${rampSt.read()}`;
  const ramp = dsp`min(1, ${ramp0} + 1 / ${Math.max(1, sr * 0.001)})`;
  rampSt.write(ramp);

  const maxDur = dsp`${swellSec} + ${decaySec} * 1.45`;
  const active = dsp`${hasSwell} > 0.5 ? (${t} < ${maxDur} ? 1 : 0) : (${hitPlate} > 0.0001 ? 1 : 0)`;
  ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 12`);

  const keepPhase = dsp`${p.Roll} > 0.01 ? 1 : 0`;
  const pitchMult = dsp`exp2((${portScalar(r.Pitch)} - 36 + ${p.Tune} + 0.3 * ${ex.hand}) / 12)`;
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
  const bloom = dsp`clamp(${hitPlate} * ${ex.amount}, 0, 1)`;
  const effShimmer = dsp`clamp(${p.Shimmer} + 0.35 * ${bloom}, 0, 1)`;
  const raw = dsp`lerp(${noise} * 0.85, ${metal} * 0.8 + ${noise} * 0.45, ${effShimmer})`;
  const filtered = emitBiquad(ctx, "crHpBq", raw, hpCf);

  const swellU = dsp`clamp(${t} / max(0.002, ${swellSec}), 0, 1)`;
  const swellEnv = dsp`(${t} < ${swellSec} ? ${swellU} * ${swellU} * ${swellU} : exp((-5.2 * (${t} - ${swellSec})) / ${decaySec})) * ${ex.vel}`;
  const hitEnv = ex.drive("Level", dsp`${hitPlate} * ${ramp}`);
  const env = dsp`${hasSwell} > 0.5 ? ${swellEnv} : ${hitEnv}`;

  ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(1.4 * ${filtered} * ${env}) : 0`);
}

function makeDrumDef(name: string, defaultDecay: number, trace: (ctx: ModuleTraceContext) => void) {
  return {
    name,
    color: "#ffb486",
    description:
      "Triggered percussion voice with pitch sweep, decay, and clear, varied strokes on rolls and ratchets.",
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
    "Metallic cymbal crash and reverse-swell riser. Raise Swell to sweep noise and shimmer into a peak; Roll keeps every stick stroke clear while repeats build the ring.",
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
