import { emitSamplePlay, SAMPLER_STATE_STRIDE } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext, StateBuffer } from "../engine/dsp/types";
import { portScalar } from "./dspHelpers";
import { importSample, pcm, sounds } from "./percussionPcm";

export { importSample, pcm, sounds };

const unit = (v = 0) => [0, 1, v, "%"];

function bindSamplerStates(ctx: ModuleTraceContext, stBuf: StateBuffer): void {
  ctx.bindState("moduleId", stBuf, ["text", ctx.n.id]);
  ctx.bindState("playing", stBuf, ["toggle"]);
  ctx.bindState("cursor", stBuf, ["cell", 1]);
  ctx.bindState("lo", stBuf, ["cell", 3]);
  ctx.bindState("hi", stBuf, ["cell", 4]);
  ctx.bindState("note", stBuf, ["cell", 5]);
  ctx.bindState("zone", stBuf, ["cell", 6, -1]);
  ctx.bindState("buffer", stBuf, ["sampleLength", 2]);
}

const SAMPLER_MAX_CFG_LEN = 14 + 128 * 5;

function traceSampler(ctx: ModuleTraceContext): void {
  const { dsp, p, r, n, connected, upstreamDomains } = ctx;
  const selectMode = !connected.Select ? 0 : upstreamDomains.Select === "cv" ? 2 : 1;
  const hasGate = Boolean(connected.Gate);
  const hasTrig = Boolean(connected.Trigger);

  const cfgBuf = ctx.stateBuffer("smpCfg", SAMPLER_MAX_CFG_LEN, undefined, true);
  const rrBuf = ctx.stateBuffer("smpRr", 1, undefined, true);
  const stBuf = ctx.stateBuffer("smpSt", SAMPLER_STATE_STRIDE);
  bindSamplerStates(ctx, stBuf);
  ctx.onBeforeBlock({
    kind: "sampler",
    nodeId: n.id,
    configSlot: cfgBuf.slot,
    stateSlot: stBuf.slot,
    selectMode,
    hasGate,
    hasTrig,
  });

  const isLocalTrigger = ctx.wireSource?.("Trigger") === "note.Trigger";
  let lockPlus1: Expr;
  if (isLocalTrigger) {
    lockPlus1 = ctx.poly
      ? ctx.extVoice("note.__sampleLockPlus1")
      : ctx.extShared("host.sampleLockPlus1");
  } else {
    lockPlus1 = ctx.builder.constExpr(0);
  }

  const atk = dsp`${ctx.inputAttack("Gate")} + ${ctx.inputAttack("Trigger")}`;
  const res = emitSamplePlay(ctx, {
    stateBuf: stBuf,
    cfgBuf,
    rrBuf,
    trig: portScalar(r.Trigger),
    gate: portScalar(r.Gate),
    attack: atk,
    pitch: portScalar(r.Pitch),
    vel: portScalar(r.Velocity),
    startCv: portScalar(r.Start),
    rateCv: portScalar(r.Rate),
    selectCv: portScalar(r.Select),
    lockSlab: dsp`${lockPlus1} - 1`,
    params: [
      p.Start,
      p.End,
      p.Root,
      p.Fine,
      p.Attack,
      p.Release,
      p.Gain,
      p.Pan,
      p.Mode,
      p.Reverse,
      p.Tracking,
      p.Dynamics,
      p.Blend,
      p.Crossfade,
      p.Damper,
    ],
  });
  const mono = dsp`(${res.l} + ${res.r}) * 0.5`;
  ctx.setStereoOutput("Stereo", res.l, res.r, mono);
  ctx.setOutput("Mono", mono);
  ctx.setOutput("Position", res.pos);
  ctx.setOutput("End", res.end);
}

const inputs = {
  Trigger: ["trigger", "gate"],
  Gate: ["gate"],
  Pitch: ["pitch"],
  Velocity: ["velocity", "cv"],
};
const defaults = { Pitch: 36, Velocity: 1 };

const sampler = {
  name: "Sampler",
  color: "#81ded2",
  description:
    "Play a single recording, a mapped instrument or a layered drum. Select overrides zone choice. Dynamics sets velocity gain independently from layer selection.",
  pitched: true,
  inputs: { ...inputs, Start: ["cv"], Rate: ["cv"], Select: ["integer", "cv"] },
  defaults: { ...defaults, Rate: 1 },
  outputs: { Stereo: "stereo", Mono: "audio", Position: "cv", End: "trigger" },
  params: {
    Start: unit(),
    End: unit(1),
    Root: [0, 127, 36, "", 1],
    Fine: [-100, 100, 0, "ct"],
    Attack: [0, 500, 0, "ms"],
    Release: [1, 2000, 45, "ms"],
    Gain: [0, 2, 1, "×"],
    Pan: [-1, 1, 0, "pan"],
    Mode: [0, 2, 0, "playback", 1],
    Reverse: [0, 1, 0, "switch", 1],
    Tracking: unit(1),
    Dynamics: unit(1),
    Blend: unit(),
    Crossfade: [0, 200, 0, "ms"],
    Damper: unit(0.25),
  },
  trace: traceSampler,
};

const drumDefaults = [450, 270, 150];
const drumScales = [450, 270, 90];
const drumMaxTimes = [1.45, 0.9, 0.28];

function traceDrumTimbre(
  ctx: ModuleTraceContext,
  kind: number,
  time: Expr,
  phase: Expr,
  noise: Expr
): Expr {
  const { dsp } = ctx;
  if (kind === 0) {
    const turns = dsp`48 * ${phase} + 2 * (1 - exp(-45 * ${phase}))`;
    return dsp`sinTurns(${turns}) * exp(-10 * ${time})`;
  }
  if (kind === 1) {
    return dsp`(0.7 * ${noise} + 0.27 * sinTurns(185 * ${phase})) * exp(-17 * ${time})`;
  }
  const prod = dsp`sinTurns(3107 * ${phase}) * sinTurns(4397 * ${phase})`;
  const sgn = dsp`${prod} > 0 ? 1 : (${prod} < 0 ? -1 : 0)`;
  return dsp`(0.29 * ${noise} + 0.08 * ${sgn}) * exp(-55 * ${time})`;
}

function drum(name: string, kind: number) {
  const timeScale = drumScales[kind];
  const maxTime = drumMaxTimes[kind];
  return {
    name,
    color: "#ffb486",
    description: "Triggered percussion voice with pitch sweep and decay.",
    inputs: { Trigger: inputs.Trigger, Pitch: inputs.Pitch, Velocity: inputs.Velocity },
    outputs: { Out: "audio" },
    defaults,
    pitched: true,
    params: {
      Tune: [-24, 24, 0, "st"],
      Decay: [10, 1500, drumDefaults[kind], "ms"],
      Sweep: [0, 36, 0, "st"],
      Drive: [1, 8, 1, "×"],
    },
    trace(ctx: ModuleTraceContext) {
      const { dsp, p, r, sr } = ctx;
      const highSt = ctx.state("high", 0);
      const ageSt = ctx.state("age", 3);
      const phaseSt = ctx.state("phase", 0);
      const velSt = ctx.state("velocity", 0);
      const rngSt = ctx.state("drmRng", 0, null);

      const high = dsp`${portScalar(r.Trigger)} > 0 ? 1 : 0`;
      const edge = dsp`${high} > 0.5 ? (${highSt.read()} < 0.5 ? 1 : 0) : 0`;
      highSt.write(high);

      const t = dsp`${edge} > 0.5 ? 0 : ${ageSt.read()}`;
      const ph0 = dsp`${edge} > 0.5 ? 0 : ${phaseSt.read()}`;
      const vel = dsp`${edge} > 0.5 ? ${portScalar(r.Velocity)} : ${velSt.read()}`;
      velSt.write(vel);

      const time = dsp`${t} < 3 ? (${t} * ${timeScale}) / ${p.Decay} : ${maxTime}`;
      const active = dsp`${t} < 3 ? (${time} < ${maxTime} ? 1 : 0) : 0`;

      const key = dsp`${portScalar(r.Pitch)} - 36 + ${p.Tune}`;
      const sweepOffset = dsp`${p.Sweep} > 0 ? (${t} < 0.28 ? ${p.Sweep} * exp(-70 * ${t}) : 0) : 0`;
      const step = dsp`exp2((${key} + ${sweepOffset}) / 12) / ${sr}`;
      const nextPh = dsp`${active} > 0.5 ? ${ph0} + ${step} : ${ph0}`;
      phaseSt.write(nextPh);
      ageSt.write(dsp`${active} > 0.5 ? ${t} + ${1 / sr} : 3`);

      const effPh = dsp`${time} == 0 ? 0 : ${nextPh}`;
      const raw = traceDrumTimbre(ctx, kind, time, effPh, rngSt.noise());
      ctx.setOutput("Out", dsp`${active} > 0.5 ? tanh(${p.Drive} * ${raw}) * ${vel} : 0`);
    },
  };
}

export const percussion = {
  sampler,
  kick: drum("Kick", 0),
  snare: drum("Snare", 1),
  metal: drum("Metal", 2),
};
