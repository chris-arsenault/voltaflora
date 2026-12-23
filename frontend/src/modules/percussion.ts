import {
  emitSamplePlay,
  SAMPLER_CFG_HEADER,
  SAMPLER_RR_STRIDE,
  SAMPLER_STATE_STRIDE,
  SAMPLER_ZONE_STRIDE,
} from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext, StateBuffer } from "../engine/dsp/types";
import { portScalar } from "./dspHelpers";
import { crash, kick, metal, snare } from "./drumVoices";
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

const SAMPLER_MAX_CFG_LEN = SAMPLER_CFG_HEADER + 128 * SAMPLER_ZONE_STRIDE;

function traceSampler(ctx: ModuleTraceContext): void {
  const { dsp, p, r, n, connected, upstreamDomains } = ctx;
  const selectMode = !connected.Select ? 0 : upstreamDomains.Select === "cv" ? 2 : 1;
  const hasGate = Boolean(connected.Gate);
  const hasTrig = Boolean(connected.Trigger);

  const cfgBuf = ctx.stateBuffer("smpCfg", SAMPLER_MAX_CFG_LEN, undefined, true);
  const rrBuf = ctx.stateBuffer("smpRr", SAMPLER_RR_STRIDE, undefined, true);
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
      p.Drive,
      p.Roll,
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
    "Play a single recording, a mapped instrument or a layered drum. Select overrides zone choice. Dynamics sets velocity gain, Drive adds soft-clipped punch, and Roll shapes fast repeats like real strokes: clear attacks, damped ringing and alternating hands.",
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
    Gain: [0, 4, 1, "×", 0, "quad"],
    Pan: [-1, 1, 0, "pan"],
    Mode: [0, 2, 0, "playback", 1],
    Reverse: [0, 1, 0, "switch", 1],
    Tracking: unit(1),
    Dynamics: unit(1),
    Drive: [1, 8, 1, "×"],
    Roll: unit(0.7),
    Blend: unit(),
    Crossfade: [0, 200, 0, "ms"],
    Damper: unit(0.25),
  },
  trace: traceSampler,
};

export const percussion = {
  sampler,
  kick,
  snare,
  metal,
  crash,
};
