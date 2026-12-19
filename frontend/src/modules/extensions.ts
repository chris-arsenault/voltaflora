import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { sequencing } from "../sequencing/sequencing";
import { portScalar, portStereo } from "./dspHelpers";
import { asSharedExpr, packetExtensions } from "./extensionPackets";

const cv = ["cv"];
const audio = ["audio"];
const gate = ["trigger", "gate"];

function add(
  name: string,
  description: string,
  inputs: Record<string, string[]>,
  outputs: Record<string, string>,
  params: Record<string, unknown>,
  trace: (ctx: ModuleTraceContext) => void
) {
  return {
    name,
    description,
    inputs,
    outputs,
    params,
    color: "#9ad9e4",
    prepare: () => () => {},
    trace,
  };
}

function traceSpread(ctx: ModuleTraceContext): void {
  const { dsp, p, r } = ctx;
  const inShared = asSharedExpr(ctx, portScalar(r.In));
  const lanes = ctx.activeLanes;
  let idxExpr: Expr;
  if (ctx.poly) {
    idxExpr = ctx.voiceIndex();
  } else {
    idxExpr = dsp`${ctx.extShared("host.slot")} * ${ctx.unison} + ${ctx.extShared("host.copy")}`;
  }
  const offset =
    lanes <= 1
      ? ctx.builder.constExpr(0, ctx.poly)
      : dsp`((${idxExpr} * 2) / ${lanes - 1} - 1) * ${p.Amount}`;
  ctx.setOutput("Out", dsp`${inShared} + ${offset}`);
  ctx.setOutput("Thru", inShared);
}

function traceStochastic(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const aSt = ctx.state("a", 0);
  const bSt = ctx.state("b", 0);
  const cSt = ctx.state("c", 0);
  const zSt = ctx.state("z", 0);
  const rngSt = ctx.state("drfRng", 0, null);

  const clk = portScalar(r.Clock);
  const aNext = dsp`${aSt.read()} + ${p.Rate} / ${sr}`;
  const clkEdge = dsp`${clk} != 0 ? (${zSt.read()} == 0 ? 1 : 0) : 0`;
  const fire = dsp`${aNext} >= 1 ? 1 : ${clkEdge}`;
  aSt.write(dsp`${fire} > 0.5 ? 0 : ${aNext}`);

  const x = rngSt.noise();
  const prevB = bSt.read();
  const stepped = dsp`clamp(${prevB} + ${p.Step} * ${x}, -1, 1)`;
  const chaos = dsp`1 - 1.95 * ${prevB} * ${prevB}`;
  const candB = dsp`${p.Mode} < 0.5 ? ${x} : (${p.Mode} < 1.5 ? ${stepped} : ${chaos})`;
  const nextB = dsp`${fire} > 0.5 ? ${candB} : ${prevB}`;
  bSt.write(nextB);
  zSt.write(clk);

  const prevC = cSt.read();
  const nextC = dsp`${prevC} + (${nextB} - ${prevC}) / (1 + ${p.Smooth} * ${0.1 * sr})`;
  cSt.write(nextC);
  ctx.setOutput("Out", nextC);
}

export const extensions: Record<string, any> = {
  ...sequencing,
  ...packetExtensions,
  unitdelay: add(
    "Unit Delay",
    "One sample of memory. Place this on a feedback cable to choose the exact delay boundary.",
    { In: ["audio", "cv"] },
    { Out: "audio" },
    {},
    (ctx) => {
      const st = ctx.state("a", 0);
      ctx.setOutput("Out", st.read());
      const next = portScalar(ctx.r.In);
      ctx.commit(() => st.write(next));
    }
  ),
  busin: add(
    "Bus Input",
    "Insert, return or master audio. Out is the mono mix.",
    {},
    { Out: "audio", L: "audio", R: "audio", Pair: "stereo" },
    {},
    (ctx) => {
      const a = ctx.extShared("host.busL");
      const b = ctx.extShared("host.busR");
      const mono = ctx.dsp`(${a} + ${b}) * 0.5`;
      ctx.setOutput("L", a);
      ctx.setOutput("R", b);
      ctx.setOutput("Out", mono);
      ctx.setStereoOutput("Pair", a, b, mono);
    }
  ),
  spread: {
    ...add(
      "Voice Spread",
      "Add a symmetric lane offset. Thru carries the original shared signal.",
      { In: cv },
      { Out: "cv", Thru: "cv" },
      { Amount: [0, 1, 0.5, "%"] },
      traceSpread
    ),
    perVoice: true,
    sharedInputs: ["In"],
    sharedOutputs: ["Thru"],
  },
  sidechain: add(
    "Sidechain",
    "Previous sample of the channel selected in Mixer. Envelope is a smoothed level.",
    {},
    { Out: "audio", Env: "cv", Mod: "cv" },
    { Release: [5, 900, 120, "ms"] },
    (ctx) => {
      const { dsp, p, sr } = ctx;
      const modIn = ctx.extShared("host.modIn");
      const side = ctx.extShared("host.side");
      const aSt = ctx.state("a", 0);
      const decay = dsp`1 - 1 / (${sr * 0.001} * ${p.Release})`;
      const env = dsp`max(abs(${side}), ${aSt.read()} * ${decay})`;
      aSt.write(env);
      ctx.setOutput("Mod", modIn);
      ctx.setOutput("Out", side);
      ctx.setOutput("Env", env);
    }
  ),
  slew: add(
    "Slew",
    "Separate rise and fall times for smoothing or portamento.",
    { In: ["cv", "velocity", "gate", "trigger"] },
    { Out: "cv" },
    { Rise: [0.1, 2000, 45, "ms"], Fall: [0.1, 2000, 180, "ms"] },
    (ctx) => {
      const { dsp, p, r, sr } = ctx;
      const aSt = ctx.state("a", 0);
      const x = portScalar(r.In);
      const cur = aSt.read();
      const tMs = dsp`${x} > ${cur} ? ${p.Rise} : ${p.Fall}`;
      const alpha = dsp`min(1, 1000 / (${sr} * ${tMs}))`;
      const next = dsp`${cur} + (${x} - ${cur}) * ${alpha}`;
      aSt.write(next);
      ctx.setOutput("Out", next);
    }
  ),
  p2cv: add(
    "Pitch to CV",
    "Map semitones around a center note into a bipolar voltage.",
    { In: ["pitch"] },
    { Out: "cv" },
    { Center: [0, 127, 60, "", 1], Span: [1, 120, 24, "st"] },
    (ctx) => {
      const { dsp, p, r } = ctx;
      ctx.setOutput("Out", dsp`clamp((${portScalar(r.In)} - ${p.Center}) / ${p.Span}, -1, 1)`);
    }
  ),
  freq: add(
    "Pitch to Hz",
    "Convert MIDI pitch to frequency.",
    { In: ["pitch"] },
    { Hz: "hz" },
    {},
    (ctx) => ctx.setOutput("Hz", ctx.dsp`440 * exp2((${portScalar(ctx.r.In)} - 69) / 12)`)
  ),
  hzpitch: add(
    "Hz to Pitch",
    "Convert cycles per second to a MIDI pitch.",
    { Hz: ["hz"] },
    { Pitch: "pitch" },
    {},
    (ctx) => {
      const { dsp, r } = ctx;
      ctx.setOutput(
        "Pitch",
        dsp`clamp(69 + 12 * log2(max(0.01, ${portScalar(r.Hz)}) / 440), 0, 127)`
      );
    }
  ),
  edge: add(
    "Gate Edge",
    "Separate rising and falling edge pulses.",
    { In: gate },
    { Rise: "trigger", Fall: "trigger" },
    {},
    (ctx) => {
      const { dsp, r } = ctx;
      const zSt = ctx.state("z", 0);
      const x = dsp`${portScalar(r.In)} > 0 ? 1 : 0`;
      const prev = zSt.read();
      ctx.setOutput("Rise", dsp`${x} > 0.5 ? (${prev} < 0.5 ? 1 : 0) : 0`);
      ctx.setOutput("Fall", dsp`${x} < 0.5 ? (${prev} > 0.5 ? 1 : 0) : 0`);
      zSt.write(x);
    }
  ),
  stochastic: add(
    "Drift",
    "Clocked random walk, stepped uniform or smoothed chaos.",
    { Clock: gate },
    { Out: "cv" },
    {
      Rate: [0.01, 60, 2, "Hz"],
      Mode: [0, 2, 1, "", 1],
      Step: [0, 1, 0.25, ""],
      Smooth: [0, 1, 0.2, ""],
    },
    traceStochastic
  ),
  stereo: add(
    "Stereo Pair",
    "Pack left and right into a two-channel audio socket.",
    { L: audio, R: audio },
    { Pair: "stereo" },
    {},
    (ctx) => {
      const l = portScalar(ctx.r.L);
      const right = portScalar(ctx.r.R);
      ctx.setStereoOutput("Pair", l, right, ctx.dsp`(${l} + ${right}) * 0.5`);
    }
  ),
  split: add(
    "Stereo Split",
    "Separate a stereo socket into two audio cables.",
    { In: ["stereo"] },
    { L: "audio", R: "audio" },
    {},
    (ctx) => {
      const pair = portStereo(ctx, ctx.r.In);
      ctx.setOutput("L", pair.l);
      ctx.setOutput("R", pair.r);
    }
  ),
  stereoout: add(
    "Stereo Output",
    "Send a stereo socket to both channels.",
    { In: ["stereo"] },
    {},
    { Level: [0, 1, 0.65, "%"] },
    (ctx) => {
      const { dsp, p, r } = ctx;
      const pair = portStereo(ctx, r.In);
      ctx.addSink(dsp`${p.Level} * ${pair.l}`, dsp`${p.Level} * ${pair.r}`);
    }
  ),
};
