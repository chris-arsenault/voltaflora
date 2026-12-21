import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { portScalar, traceBandlimitedOscWave } from "./dspHelpers";

const continuous = ["audio", "cv", "pitch", "gate", "trigger", "velocity"];
const gate = ["trigger", "gate"];

export const CHORD_QUALITIES = [
  "Minor",
  "Major",
  "Min7",
  "Maj7",
  "Dom7",
  "Sus2",
  "Sus4",
  "Fifth",
] as const;

const CHORD_INTERVALS: number[] = [
  0,
  3,
  7,
  12, // Minor
  0,
  4,
  7,
  12, // Major
  0,
  3,
  7,
  10, // Min7
  0,
  4,
  7,
  11, // Maj7
  0,
  4,
  7,
  10, // Dom7
  0,
  2,
  7,
  12, // Sus2
  0,
  5,
  7,
  12, // Sus4
  0,
  7,
  12,
  19, // Fifth
];

const CHORD_PAN = [-0.85, -0.28, 0.28, 0.85] as const;
const CHORD_DETUNE = [-1, -0.33, 0.33, 1] as const;

const DEJAVU_MAX_STEPS = 16;

function traceDejaVuClock(
  ctx: ModuleTraceContext,
  rstEdge: Expr,
  needsInit: Expr
): { fire: Expr; period: Expr } {
  const { dsp, p, r, sr, connected } = ctx;
  const clkPhSt = ctx.state("dvClkPh", 0, null);
  const clkPrevSt = ctx.state("dvClkZ", 0, null);
  const lastPeriodSt = ctx.state("dvPer", Math.round(sr * 0.25), null);
  const gateDurSt = ctx.state("dvGDur", Math.round(sr * 0.12), null);

  let stepFire: Expr;
  let period: Expr;
  if (connected.Clock) {
    const cHigh = dsp`${portScalar(r.Clock)} > 0 ? 1 : 0`;
    stepFire = dsp`${cHigh} > 0.5 ? (${clkPrevSt.read()} < 0.5 ? 1 : 0) : 0`;
    clkPrevSt.write(cHigh);
    const perNext = dsp`min(${sr * 2}, ${lastPeriodSt.read()} + 1)`;
    period = dsp`${stepFire} > 0.5 ? max(64, ${perNext}) : ${gateDurSt.read()}`;
    lastPeriodSt.write(dsp`${stepFire} > 0.5 ? 0 : ${perNext}`);
  } else {
    const phNext = dsp`${clkPhSt.read()} + ${p.Rate} / ${sr}`;
    stepFire = dsp`${phNext} >= 1 ? 1 : 0`;
    clkPhSt.write(dsp`${stepFire} > 0.5 ? ${phNext} - floor(${phNext}) : ${phNext}`);
    period = dsp`clamp(${sr} / max(0.1, ${p.Rate}), 64, ${sr * 2})`;
  }
  const fire = dsp`${needsInit} > 0.5 ? 1 : (${rstEdge} > 0.5 ? 1 : ${stepFire})`;
  const gateDur = dsp`${fire} > 0.5 ? ${period} * 0.6 : ${gateDurSt.read()}`;
  gateDurSt.write(gateDur);
  return { fire, period: gateDur };
}

function traceDejaVu(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const buf = ctx.stateBuffer("dvBuf", DEJAVU_MAX_STEPS * 3);
  const initSt = ctx.state("dvInit", 0, null);
  const idxSt = ctx.state("dvIdx", 0, null);
  const rstPrevSt = ctx.state("dvRstZ", 0, null);
  const gateAgeSt = ctx.state("dvGAge", 0, null);
  const curCvSt = ctx.state("dvCv", 0, null);
  const curVelSt = ctx.state("dvVel", 0.8, null);
  const curGateSt = ctx.state("dvGate", 0, null);
  const rng = ctx.state("dvRng", 0, null);

  const needsInit = dsp`${initSt.read()} < 0.5 ? 1 : 0`;
  const rstHigh = dsp`${portScalar(r.Reset)} > 0 ? 1 : 0`;
  const rstEdge = dsp`${rstHigh} > 0.5 ? (${rstPrevSt.read()} < 0.5 ? 1 : 0) : 0`;
  rstPrevSt.write(rstHigh);

  const { fire, period: gateDur } = traceDejaVuClock(ctx, rstEdge, needsInit);
  const steps = dsp`clamp(round(${p.Steps}), 2, ${DEJAVU_MAX_STEPS})`;
  const randA = dsp`0.5 + 0.5 * ${rng.noise()}`;
  const randB = dsp`0.5 + 0.5 * ${rng.noise()}`;
  const permuteProb = dsp`max(0, (${p.DejaVu} - 0.5) * 2)`;
  const seqIdx = dsp`${rstEdge} > 0.5 ? 0 : (${idxSt.read()} + 1) % ${steps}`;
  const jumpIdx = dsp`floor(${randA} * ${steps}) % ${steps}`;
  const nextIdx = dsp`${fire} > 0.5 ? (${randB} < ${permuteProb} ? ${jumpIdx} : ${seqIdx}) : ${idxSt.read()}`;
  idxSt.write(nextIdx);

  const freshProb = dsp`max(0, 1 - ${p.DejaVu} * 2)`;
  const doFresh = dsp`${fire} > 0.5 ? (${randA} < ${freshProb} ? 1 : 0) : 0`;
  const newCv = rng.noise();
  const newVel = dsp`0.5 + 0.5 * ${rng.noise()}`;
  const newGate = dsp`0.5 + 0.5 * ${rng.noise()}`;

  for (let i = 0; i < DEJAVU_MAX_STEPS; i++) {
    const sPitch = dsp`sinTurns((${i + 1} * 0.1731 + ${p.Seed} * 0.0371) % 1)`;
    const sVel = dsp`0.5 + 0.5 * sinTurns((${i + 1} * 0.2917 + ${p.Seed} * 0.0713) % 1)`;
    const sGate = dsp`0.5 + 0.5 * sinTurns((${i + 1} * 0.4319 + ${p.Seed} * 0.1137) % 1)`;
    const isSel = dsp`abs(${nextIdx} - ${i}) < 0.5 ? ${doFresh} : 0`;
    buf.writeScalar(
      i * 3,
      dsp`${needsInit} > 0.5 ? ${sPitch} : (${isSel} > 0.5 ? ${newCv} : ${buf.readScalar(i * 3)})`
    );
    buf.writeScalar(
      i * 3 + 1,
      dsp`${needsInit} > 0.5 ? ${sVel} : (${isSel} > 0.5 ? ${newVel} : ${buf.readScalar(i * 3 + 1)})`
    );
    buf.writeScalar(
      i * 3 + 2,
      dsp`${needsInit} > 0.5 ? ${sGate} : (${isSel} > 0.5 ? ${newGate} : ${buf.readScalar(i * 3 + 2)})`
    );
  }
  initSt.write(1);

  const slotBase = dsp`${nextIdx} * 3`;
  const pickCv = buf.readAt(slotBase, 0, DEJAVU_MAX_STEPS * 3);
  const pickVel = buf.readAt(dsp`${slotBase} + 1`, 0, DEJAVU_MAX_STEPS * 3);
  const pickGate = buf.readAt(dsp`${slotBase} + 2`, 0, DEJAVU_MAX_STEPS * 3);

  const heldCv = dsp`${fire} > 0.5 ? ${pickCv} : ${curCvSt.read()}`;
  const heldVel = dsp`${fire} > 0.5 ? clamp(0.35 + ${pickVel} * 0.65, 0.1, 1) : ${curVelSt.read()}`;
  const heldGate = dsp`${fire} > 0.5 ? (${pickGate} < ${p.Gate} ? 1 : 0) : ${curGateSt.read()}`;
  curCvSt.write(heldCv);
  curVelSt.write(heldVel);
  curGateSt.write(heldGate);

  const age = dsp`${fire} > 0.5 ? 0 : min(${sr * 4}, ${gateAgeSt.read()} + 1)`;
  gateAgeSt.write(age);
  ctx.setOutput(
    "Pitch",
    dsp`clamp(60 + (${heldCv} * ${p.Spread} + ${p.Bias} * 0.5) * 24, 12, 108)`
  );
  ctx.setOutput("Gate", dsp`${heldGate} > 0.5 ? (${age} < ${gateDur} ? 1 : 0) : 0`);
  ctx.setOutput("Velocity", heldVel);
  ctx.setOutput("CV", heldCv);
}

function traceChordVoice(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, connected } = ctx;
  const tbl = ctx.stateBuffer("chInt", CHORD_INTERVALS.length, CHORD_INTERVALS, true);
  const basePitch = portScalar(r.Pitch);
  const fm = portScalar(r.FM);
  const qualMod = connected.Quality ? dsp`${portScalar(r.Quality)} * 4` : ctx.builder.constExpr(0);
  const qual = dsp`clamp(round(${p.Quality} + ${qualMod}), 0, ${CHORD_QUALITIES.length - 1})`;
  const inv = dsp`clamp(round(${p.Invert}), 0, 3)`;

  let sumL: Expr = ctx.builder.constExpr(0);
  let sumR: Expr = ctx.builder.constExpr(0);
  for (let i = 0; i < 4; i++) {
    const phSt = ctx.state(`chPh${i}`, i * 0.23, null);
    const semi = tbl.readAt(dsp`${qual} * 4 + ${i}`, 0, CHORD_INTERVALS.length);
    const octBump = dsp`${i} < ${inv} ? 12 : 0`;
    const detune = dsp`(${CHORD_DETUNE[i]} * ${p.Detune}) / 100`;
    const note = dsp`${basePitch} + ${semi} + ${octBump} + ${detune} + 12 * ${fm}`;
    const step = dsp`min(0.46, (440 * exp2((${note} - 69) / 12)) / ${sr})`;
    const nextPh = dsp`(${phSt.read()} + ${step}) % 1`;
    phSt.write(nextPh);
    const sig = traceBandlimitedOscWave(dsp, p.Wave, nextPh, step);
    const pan = dsp`${CHORD_PAN[i]} * ${p.Spread}`;
    const gL = dsp`sqrt(0.5 * (1 - ${pan}))`;
    const gR = dsp`sqrt(0.5 * (1 + ${pan}))`;
    sumL = i === 0 ? dsp`${sig} * ${gL}` : dsp`${sumL} + ${sig} * ${gL}`;
    sumR = i === 0 ? dsp`${sig} * ${gR}` : dsp`${sumR} + ${sig} * ${gR}`;
  }
  const outL = dsp`clamp(${sumL} * 0.42, -4, 4)`;
  const outR = dsp`clamp(${sumR} * 0.42, -4, 4)`;
  const mono = dsp`(${outL} + ${outR}) * 0.5`;
  ctx.setOutput("Out", mono);
  ctx.setStereoOutput("Pair", outL, outR, mono);
}

function traceSubharm(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const ph0St = ctx.state("shPh0", 0, null);
  const ph1St = ctx.state("shPh1", 0.17, null);
  const ph2St = ctx.state("shPh2", 0.39, null);

  const note = dsp`${portScalar(r.Pitch)} + ${p.Tune} + 12 * ${portScalar(r.FM)}`;
  const f0 = dsp`440 * exp2((${note} - 69) / 12)`;
  const step0 = dsp`min(0.46, ${f0} / ${sr})`;
  const step1 = dsp`min(0.46, (${f0} / max(1, round(${p.Div1}))) / ${sr})`;
  const step2 = dsp`min(0.46, (${f0} / max(1, round(${p.Div2}))) / ${sr})`;

  const n0 = dsp`(${ph0St.read()} + ${step0}) % 1`;
  const n1 = dsp`(${ph1St.read()} + ${step1}) % 1`;
  const n2 = dsp`(${ph2St.read()} + ${step2}) % 1`;
  ph0St.write(n0);
  ph1St.write(n1);
  ph2St.write(n2);

  const mainSig = traceBandlimitedOscWave(dsp, p.Wave, n0, step0);
  const sub1Sig = traceBandlimitedOscWave(dsp, p.Wave, n1, step1);
  const sub2Sig = traceBandlimitedOscWave(dsp, p.Wave, n2, step2);

  const mix = dsp`clamp(${mainSig} * ${p.Main} + ${sub1Sig} * ${p.Sub1} + ${sub2Sig} * ${p.Sub2}, -4, 4)`;
  ctx.setOutput("Out", mix);
  ctx.setOutput("Sub1", sub1Sig);
  ctx.setOutput("Sub2", sub2Sig);
}

export const creativeGenerators: Record<string, ModuleDefinition> = {
  dejavu: {
    name: "Déjà Vu",
    color: "#ffdc81",
    description:
      "Marbles-style random loop generator. DejaVu morphs from fresh randomness (0%) to a locked repeating loop (50%) to shuffled loop permutations (100%).",
    inputs: { Clock: gate, Reset: gate },
    outputs: { Pitch: "pitch", Gate: "gate", Velocity: "velocity", CV: "cv" },
    params: {
      DejaVu: [0, 1, 0.5, "%"],
      Steps: [2, 16, 8, "", 1],
      Rate: [0.2, 20, 4, "Hz", 0, "log"],
      Spread: [0, 1, 0.5, "%"],
      Bias: [-1, 1, 0, "%"],
      Gate: [0.1, 1, 0.75, "%"],
      Seed: [1, 999, 17, "", 1],
    },
    trace: traceDejaVu,
  },
  chordvoice: {
    name: "Chord Voice",
    color: "#8ce4b4",
    pitched: true,
    defaults: { Pitch: 48 },
    description:
      "Four-voice polyphonic chord oscillator with selectable chord quality, live inversions, detune and stereo spread.",
    inputs: { Pitch: ["pitch"], FM: continuous, Quality: ["cv", "integer"] },
    outputs: { Out: "audio", Pair: "stereo" },
    params: {
      Quality: [0, CHORD_QUALITIES.length - 1, 0, "chordQuality", 1],
      Invert: [0, 3, 0, "", 1],
      Wave: [0, 3, 1, "wave", 1],
      Detune: [0, 40, 8, "ct"],
      Spread: [0, 1, 0.65, "%"],
    },
    trace: traceChordVoice,
  },
  subharm: {
    name: "Subharmonic",
    color: "#8ce4b4",
    pitched: true,
    defaults: { Pitch: 60 },
    description:
      "Subharmonicon-style oscillator with two just-intonation subharmonic frequency dividers underneath the fundamental.",
    inputs: { Pitch: ["pitch"], FM: continuous },
    outputs: { Out: "audio", Sub1: "audio", Sub2: "audio" },
    params: {
      Wave: [0, 3, 1, "wave", 1],
      Tune: [-24, 24, 0, "st", 1],
      Div1: [1, 16, 3, "", 1],
      Div2: [1, 16, 4, "", 1],
      Main: [0, 1, 0.7, "%"],
      Sub1: [0, 1, 0.55, "%"],
      Sub2: [0, 1, 0.45, "%"],
    },
    trace: traceSubharm,
  },
};
