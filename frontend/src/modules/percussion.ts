import { registerRecordingSlab } from "../audio/slabRegistry";
import { emitSamplePlay, SAMPLER_STATE_STRIDE } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleNode } from "../engine/model";
import { asset, mapping, ready } from "../samples/sampleBanks";
import { portScalar } from "./dspHelpers";
import { importSample, pcm, sounds, validateSampleMap } from "./percussionPcm";

export { importSample, pcm, sounds };

const unit = (v = 0) => [0, 1, v, "%"];

function populateSamplerConfig(
  dst: Float64Array,
  n: ModuleNode,
  selectMode: number,
  hasGate: boolean,
  hasTrig: boolean
): void {
  const mapped = mapping(n.sample);
  const bankKey = n.sample?.bank as string | undefined;
  dst[0] = mapped ? 1 : 0;
  dst[1] = mapped?.layers ?? 1;
  dst[2] = mapped ? 0 : registerRecordingSlab(pcm(n.sample));
  dst[3] = selectMode;
  dst[4] = hasGate ? 1 : 0;
  dst[5] = hasTrig ? 1 : 0;
  const hasGrandRelease = bankKey === "grand" && ready("release");
  dst[6] = hasGrandRelease ? 1 : 0;
  for (let i = 0; i < 6; i++) {
    const relRec = hasGrandRelease ? asset("release", i) : undefined;
    dst[7 + i] = relRec ? registerRecordingSlab(relRec) : 0;
  }
  if (!mapped) {
    dst[13] = 0;
    return;
  }
  if (!bankKey) validateSampleMap(mapped);
  const zones = mapped.zones as Array<Record<string, any>>;
  dst[13] = zones.length;
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const rec = bankKey ? asset(bankKey, i) : pcm(z.file);
    const off = 14 + i * 5;
    dst[off] = rec ? registerRecordingSlab(rec) : 0;
    dst[off + 1] = z.lo;
    dst[off + 2] = z.hi;
    dst[off + 3] = z.layer;
    dst[off + 4] = z.root - (z.cents ?? 0) / 100;
  }
}

function bindSamplerStates(
  ctx: ModuleTraceContext,
  stBuf: import("../engine/dsp/types").StateBuffer
): void {
  const moduleId = ctx.n.id;
  ctx.bindState("moduleId", stBuf, { get: () => moduleId });
  ctx.bindState("playing", stBuf, {
    get: (s) => Boolean((s[0] ?? 0) > 0.5),
    set: (s, v) => {
      s[0] = v ? 1 : 0;
    },
  });
  ctx.bindState("cursor", stBuf, { get: (s) => s[1] ?? 0 });
  ctx.bindState("lo", stBuf, { get: (s) => s[3] ?? 0 });
  ctx.bindState("hi", stBuf, { get: (s) => s[4] ?? 0 });
  ctx.bindState("note", stBuf, { get: (s) => s[5] ?? 0 });
  ctx.bindState("zone", stBuf, { get: (s) => s[6] ?? -1 });
  ctx.bindState("buffer", stBuf, {
    get: (s) => {
      const len = Math.max(1, s[2] ?? 1);
      return { left: { length: len }, right: { length: len } };
    },
  });
}

const SAMPLER_MAX_CFG_LEN = 14 + 128 * 5;
const UNSET_SAMPLE = Symbol("unsetSample");

function traceSampler(ctx: ModuleTraceContext): void {
  const { dsp, p, r, n, connected, upstreamDomains } = ctx;
  const selectMode = !connected.Select ? 0 : upstreamDomains.Select === "cv" ? 2 : 1;
  const hasGate = Boolean(connected.Gate);
  const hasTrig = Boolean(connected.Trigger);
  const initCfg = new Float64Array(SAMPLER_MAX_CFG_LEN);
  populateSamplerConfig(initCfg, n, selectMode, hasGate, hasTrig);

  const cfgBuf = ctx.stateBuffer("smpCfg", SAMPLER_MAX_CFG_LEN, initCfg, true);
  const rrBuf = ctx.stateBuffer("smpRr", 1, undefined, true);
  const stBuf = ctx.stateBuffer("smpSt", SAMPLER_STATE_STRIDE);
  bindSamplerStates(ctx, stBuf);

  let lastSample: unknown = UNSET_SAMPLE;
  let wasBankReady = false;
  let wasRelReady = false;
  ctx.onBeforeBlock(({ kernel }) => {
    const curBank = (n.sample as { bank?: string } | undefined)?.bank;
    const nowBank = curBank ? ready(curBank) : false;
    const nowRel = curBank === "grand" ? ready("release") : false;
    if (n.sample !== lastSample || nowBank !== wasBankReady || nowRel !== wasRelReady) {
      const swapped = lastSample !== UNSET_SAMPLE && n.sample !== lastSample;
      lastSample = n.sample;
      wasBankReady = nowBank;
      wasRelReady = nowRel;
      populateSamplerConfig(kernel.stateSlotView(cfgBuf.slot), n, selectMode, hasGate, hasTrig);
      if (swapped) {
        const st = kernel.stateSlotView(stBuf.slot);
        for (let off = 0; off < st.length; off += SAMPLER_STATE_STRIDE) {
          st[off] = 0;
          st[off + 7] = 0;
        }
      }
    }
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
  prepare: () => () => {},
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
    prepare: () => () => {},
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
