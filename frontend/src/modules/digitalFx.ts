import { allocDelayRing, emitBiquad, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition, ModuleNode } from "../engine/model";
import { portScalar, portStereo } from "./dspHelpers";
import {
  TAU,
  type FxPlotContext,
  makeStereoFx,
  traceBiquadLowpassCoeffs,
  traceTickBiquadCoeffs,
} from "./fxShared";
import { divisions, secondsFor } from "./divisions";
import { traceSeededRng } from "./seededRng";

const GATE = ["trigger", "gate"];
const DIVISION_BEATS = divisions.map((d) => d.beats);

function divisionParam(label: string): [number, number, number, string, number] {
  return [0, divisions.length - 1, divisions.findIndex((d) => d.label === label), "division", 1];
}

function traceBitcrushWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const accumSt = ctx.state("bcAcc", 0, null);
  const heldLSt = ctx.state("bcHL", 0, null);
  const heldRSt = ctx.state("bcHR", 0, null);
  const rngSt = ctx.state("bcRng", 0, null);
  const lpCf = traceTickBiquadCoeffs(ctx, "bcLp", [p.Tone], () =>
    traceBiquadLowpassCoeffs(dsp, sr, dsp`600 * pow(30, ${p.Tone})`, 0.72)
  );

  const jitter = dsp`1 + ${p.Jitter} * 0.45 * ${rngSt.noise()}`;
  const step = dsp`min(1, max(200, ${p.Rate} * ${jitter}) / ${sr})`;
  const accumNext = dsp`${accumSt.read()} + ${step}`;
  const fire = dsp`${accumNext} >= 1 ? 1 : 0`;
  accumSt.write(dsp`${fire} > 0.5 ? ${accumNext} - floor(${accumNext}) : ${accumNext}`);

  const levels = dsp`exp2(max(1, ${p.Bits} - 1))`;
  const qL = dsp`round(clamp(${inL}, -1, 1) * ${levels}) / ${levels}`;
  const qR = dsp`round(clamp(${inR}, -1, 1) * ${levels}) / ${levels}`;
  const heldL = dsp`${fire} > 0.5 ? ${qL} : ${heldLSt.read()}`;
  const heldR = dsp`${fire} > 0.5 ? ${qR} : ${heldRSt.read()}`;
  heldLSt.write(heldL);
  heldRSt.write(heldR);

  return {
    l: emitBiquad(ctx, "bcLpL", heldL, lpCf),
    r: emitBiquad(ctx, "bcLpR", heldR, lpCf),
  };
}

function bitcrushPlot({ p, c, h, line }: FxPlotContext): void {
  const steps = Math.max(2, Math.round(2 ** Math.min(6, p.Bits - 1)));
  line(
    (x: number) => {
      const raw = Math.sin(x * TAU * 1.5);
      const q = Math.round(raw * steps) / steps;
      return 0.5 - 0.36 * q;
    },
    "#ff94b8",
    1.7
  );
  c.font = "11px monospace";
  c.fillStyle = "#ffd1e1";
  c.fillText(`${p.Bits.toFixed(1)} bit  ${Math.round(p.Rate)} Hz`, 9, h - 7);
}

interface StutterSlicePlan {
  slice: Expr;
  span: Expr;
  spanLen: Expr;
  nowFrozen: Expr;
  startFreeze: Expr;
  retrigEdge: Expr;
}

function traceStutterCapture(
  ctx: ModuleTraceContext,
  cap: number,
  targetSlice: Expr
): StutterSlicePlan {
  const { dsp, p, r } = ctx;
  const frozenSt = ctx.state("stutFrz", 0, null);
  ctx.bindState("frozen", frozenSt, ["toggle"]);
  const recSt = ctx.state("stutRec", 0, null);
  const sliceSt = ctx.state("stutSlc", 64, null);
  const spanSt = ctx.state("stutSpn", 1, null);
  const retrigZSt = ctx.state("stutRtZ", 0, null);

  const retrigHigh = dsp`${portScalar(r.Retrig)} > 0 ? 1 : 0`;
  const retrigEdge = dsp`${retrigHigh} > 0.5 ? (${retrigZSt.read()} < 0.5 ? 1 : 0) : 0`;
  retrigZSt.write(retrigHigh);

  const trig = dsp`(${p.Hold} > 0.5 ? 1 : 0) + (${portScalar(r.Freeze)} != 0 ? 1 : 0) > 0.5 ? 1 : 0`;
  const wasFrozen = frozenSt.read();
  const recorded0 = recSt.read();
  const reqSpan = dsp`clamp(round(${p.Span}), 1, 8)`;
  const fitSpan = dsp`max(1, min(${reqSpan}, floor(${cap - 8} / max(64, ${targetSlice}))))`;
  const canStart = dsp`${wasFrozen} < 0.5 ? (${recorded0} >= ${targetSlice} ? 1 : 0) : 0`;
  const startFreeze = dsp`${trig} > 0.5 ? ${canStart} : 0`;
  const nowFrozen = dsp`${trig} > 0.5 ? (${wasFrozen} > 0.5 ? 1 : ${startFreeze}) : 0`;
  frozenSt.write(nowFrozen);

  const slice = dsp`${startFreeze} > 0.5 ? ${targetSlice} : (${nowFrozen} > 0.5 ? ${sliceSt.read()} : ${targetSlice})`;
  const span = dsp`${startFreeze} > 0.5 ? ${fitSpan} : (${nowFrozen} > 0.5 ? ${spanSt.read()} : ${fitSpan})`;
  sliceSt.write(slice);
  spanSt.write(span);
  recSt.write(dsp`${nowFrozen} > 0.5 ? ${recorded0} : min(${cap}, ${recorded0} + 1)`);

  return {
    slice,
    span,
    spanLen: dsp`clamp(${slice} * ${span}, 64, ${cap - 4})`,
    nowFrozen,
    startFreeze,
    retrigEdge,
  };
}

function traceStutterWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr, n } = ctx;
  const maxSec = secondsFor(divisions.length - 1, 35) + 0.05;
  const ringL = allocDelayRing(ctx, "stutL", maxSec);
  const ringR = allocDelayRing(ctx, "stutR", maxSec);
  const beatsTbl = ctx.stateBuffer("stutDivs", DIVISION_BEATS.length, DIVISION_BEATS, true);

  const ageSt = ctx.state("stutAge", 0, null);
  const readOffSt = ctx.state("stutOff", 0, null);
  const repSt = ctx.state("stutRep", 0, null);
  const slotSt = ctx.state("stutSlot", 0, null);
  const revSt = ctx.state("stutRev", 0, null);
  const muteSt = ctx.state("stutMut", 0, null);

  const beats = beatsTbl.readAt(p.Division, 0, DIVISION_BEATS.length);
  const bpm = dsp`max(1, ${ctx.extShared("host.bpm")})`;
  const syncedSlice = dsp`round(${sr} * (${beats} * 60) / ${bpm})`;
  const freeSlice = dsp`round(${sr} * ${p.Time} * 0.001)`;
  const targetSlice = dsp`clamp(${n.sync === false ? freeSlice : syncedSlice}, 64, ${ringL.cap - 8})`;

  const plan = traceStutterCapture(ctx, ringL.cap, targetSlice);
  const { slice, span, spanLen, nowFrozen, startFreeze, retrigEdge } = plan;

  const recycL = emitDelayRead(ctx, ringL, spanLen, 2);
  const recycR = emitDelayRead(ctx, ringR, spanLen, 2);
  emitDelayWrite(ctx, ringL, dsp`${nowFrozen} > 0.5 ? ${recycL} : ${inL}`);
  emitDelayWrite(ctx, ringR, dsp`${nowFrozen} > 0.5 ? ${recycR} : ${inR}`);

  const age = dsp`${startFreeze} > 0.5 ? 0 : (${nowFrozen} > 0.5 ? ${ageSt.read()} : 0)`;
  const jumpNow = dsp`(${startFreeze} + (${nowFrozen} > 0.5 ? ${retrigEdge} : 0)) > 0.5 ? 1 : 0`;
  const readOff = dsp`${jumpNow} > 0.5 ? 0 : (${nowFrozen} > 0.5 ? ${readOffSt.read()} : 0)`;
  const repeats = dsp`${startFreeze} > 0.5 ? 0 : (${nowFrozen} > 0.5 ? ${repSt.read()} : 0)`;

  const nextOff = dsp`${readOff} + exp2(${p.Pitch} / 12)`;
  const wrapped = dsp`${nextOff} >= ${slice} ? 1 : 0`;
  const pickSlice = dsp`(${jumpNow} + (${nowFrozen} > 0.5 ? ${wrapped} : 0)) > 0.5 ? 1 : 0`;

  const rng = traceSeededRng(ctx, "stutRng", p.Seed, pickSlice, startFreeze);
  const defaultSlot = dsp`max(0, ${span} - 1)`;
  const randSlot = dsp`min(${defaultSlot}, floor(${rng.u2} * ${span}))`;
  const pickedSlot = dsp`${rng.u1} < ${p.Disorder} ? ${randSlot} : ${defaultSlot}`;
  const curSlot = dsp`${pickSlice} > 0.5 ? ${pickedSlot} : ${slotSt.read()}`;
  const curRev = dsp`${pickSlice} > 0.5 ? (${rng.u3} < ${p.Reverse} ? 1 : 0) : ${revSt.read()}`;
  const dropProb = dsp`max(0, (${p.Disorder} - 0.25) * 0.45)`;
  const curMute = dsp`${pickSlice} > 0.5 ? (${rng.u4} < ${dropProb} ? 1 : 0) : ${muteSt.read()}`;
  slotSt.write(dsp`${nowFrozen} > 0.5 ? ${curSlot} : ${defaultSlot}`);
  revSt.write(dsp`${nowFrozen} > 0.5 ? ${curRev} : 0`);
  muteSt.write(dsp`${nowFrozen} > 0.5 ? ${curMute} : 0`);

  const dampCf = traceTickBiquadCoeffs(ctx, "stutLp", [p.Damp, repSt.read()], () => {
    const cut = dsp`clamp(16000 * pow(1 - 0.72 * ${p.Damp}, min(8, ${repSt.read()})), 350, ${sr * 0.44})`;
    return traceBiquadLowpassCoeffs(dsp, sr, cut, 0.72);
  });

  const gateLen = dsp`max(32, ${slice} * ${p.Gate})`;
  const fade = dsp`min(48, ${gateLen} * 0.2)`;
  const envIn = dsp`${readOff} < ${fade} ? ${readOff} / ${fade} : (${readOff} > ${gateLen} - ${fade} ? (${gateLen} - ${readOff}) / ${fade} : 1)`;
  const env = dsp`${curMute} > 0.5 ? 0 : (${readOff} >= ${gateLen} ? 0 : ${envIn})`;
  const m = dsp`${readOff} % ${slice}`;
  const posInSlice = dsp`${curRev} > 0.5 ? max(0, ${slice} - 1 - ${m}) : ${m}`;
  const blockPos = dsp`${curSlot} * ${slice} + ${posInSlice}`;
  const lag = dsp`1 + ((${spanLen} + ${age} - ${blockPos}) % ${spanLen})`;

  const filtL = emitBiquad(
    ctx,
    "stutBqL",
    dsp`${emitDelayRead(ctx, ringL, lag, 0)} * ${env}`,
    dampCf
  );
  const filtR = emitBiquad(
    ctx,
    "stutBqR",
    dsp`${emitDelayRead(ctx, ringR, lag, 0)} * ${env}`,
    dampCf
  );

  readOffSt.write(
    dsp`${nowFrozen} > 0.5 ? (${wrapped} > 0.5 ? ${nextOff} - ${slice} : ${nextOff}) : 0`
  );
  repSt.write(dsp`${nowFrozen} > 0.5 ? (${wrapped} > 0.5 ? ${repeats} + 1 : ${repeats}) : 0`);
  ageSt.write(dsp`${nowFrozen} > 0.5 ? (${age} + 1) % ${spanLen} : 0`);

  return {
    l: dsp`${nowFrozen} > 0.5 ? ${filtL} : ${inL}`,
    r: dsp`${nowFrozen} > 0.5 ? ${filtR} : ${inR}`,
  };
}

function stutterBarColor(frozen: boolean, rev: boolean): string {
  if (frozen) return "#ffd478";
  return rev ? "#ff9ed2" : "#8ce8ff";
}

function stutterLabel(
  p: Record<string, number>,
  synced: boolean,
  bpm: number,
  frozen: boolean
): string {
  const div = divisions[Math.round(p.Division)] ?? divisions[4];
  const ms = synced ? Math.round(secondsFor(p.Division, bpm) * 1000) : Math.round(p.Time);
  const span = Math.max(1, Math.round(p.Span ?? 1));
  const prefix = synced ? `${div.label}  ${ms} ms` : `${ms} ms`;
  return `${prefix}  ×${span}${frozen ? "  FROZEN" : ""}`;
}

function stutterPlot({ p, c, w, h, live, bpm, n }: FxPlotContext & { n?: ModuleNode }): void {
  const synced = n?.sync !== false;
  const frozen = Boolean(live?.frozen);
  const revAmt = p.Reverse ?? 0;
  const disorder = p.Disorder ?? 0;
  for (let i = 0; i < 8; i++) {
    const amp = (1 - p.Damp * 0.65) ** (i * 0.5);
    c.fillStyle = stutterBarColor(frozen, revAmt > (i % 4) * 0.28 + 0.1);
    const x = 10 + (i * (w - 20)) / 8;
    const barW = ((w - 20) / 8) * p.Gate - 2;
    const barH = h * 0.5 * amp * (1 - disorder * 0.35 * ((i * 3) % 2));
    c.fillRect(x, h * 0.74 - barH, Math.max(2, barW), barH);
  }
  c.font = "11px monospace";
  c.fillStyle = frozen ? "#fff0c2" : "#d4f6ff";
  c.fillText(stutterLabel(p, synced, bpm || 120, frozen), 9, h - 7);
}

export function traceTranceGate(
  ctx: ModuleTraceContext,
  step: { index: Expr; phase: Expr; active: Expr; level: Expr }
): void {
  const { dsp, p, r, sr } = ctx;
  const envSt = ctx.state("tgEnv", 0, null);
  ctx.setOutput("Index", step.index);

  const open = dsp`${step.active} > 0.5 ? (${step.phase} < ${p.Width} ? 1 : 0) : 0`;
  const target = dsp`${open} > 0.5 ? ${step.level} : 0`;
  const atk = dsp`1 - exp(-1 / max(1, ${sr * 0.001} * ${p.Attack}))`;
  const rel = dsp`1 - exp(-1 / max(1, ${sr * 0.001} * ${p.Release}))`;
  const prev = envSt.read();
  const env = dsp`${prev} + (${target} - ${prev}) * (${target} > ${prev} ? ${atk} : ${rel})`;
  envSt.write(env);

  const dry = portStereo(ctx, r.In);
  const even = dsp`(floor(${step.index}) % 2) < 0.5 ? 1 : -1`;
  const wetL = dsp`${dry.l} * ${env} * (1 + ${even} * ${p.Bounce} * 0.45)`;
  const wetR = dsp`${dry.r} * ${env} * (1 - ${even} * ${p.Bounce} * 0.45)`;
  const outL = dsp`lerp(${dry.l}, ${wetL}, ${p.Mix})`;
  const outR = dsp`lerp(${dry.r}, ${wetR}, ${p.Mix})`;
  const mono = dsp`(${outL} + ${outR}) * 0.5`;
  ctx.setStereoOutput("Out", outL, outR, mono);
  ctx.setOutput("Mono", mono);
}

export const digitalFxModules: Record<string, ModuleDefinition> = {
  bitcrush: makeStereoFx({
    name: "Bitcrusher",
    color: "#ff94b8",
    description:
      "Digital bit-depth quantization and sample-rate decimation with clock jitter and post-crush low-pass tone.",
    params: {
      Bits: [1, 16, 6, ""],
      Rate: [200, 44100, 6400, "Hz", 0, "log"],
      Jitter: [0, 1, 0.1, "%"],
      Tone: [0, 1, 0.8, "%"],
      Mix: [0, 1, 0.75, "%"],
    },
    withMonoOut: true,
    tailGap: 0.01,
    render: bitcrushPlot,
    traceWet: traceBitcrushWet,
  }),
  stutter: makeStereoFx({
    name: "Buffer Mangler",
    color: "#8ce8ff",
    description:
      "Tempo-synced or millisecond buffer mangler and stutter looper. Rearrange slices with seeded Disorder jumps, omissions, Reverse, Span, Pitch and Retrig.",
    extraInputs: { Freeze: GATE, Retrig: GATE },
    params: {
      Division: divisionParam("1/16"),
      Time: [5, 500, 80, "ms", 0, "log"],
      Hold: [0, 1, 0, "switch", 1],
      Span: [1, 8, 1, "", 1],
      Disorder: [0, 1, 0, "%"],
      Reverse: [0, 1, 0, "%"],
      Gate: [0.1, 1, 0.78, "%"],
      Pitch: [-12, 12, 0, "st", 1],
      Damp: [0, 1, 0.2, "%"],
      Seed: [1, 65535, 137, "", 1],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.05,
    render: stutterPlot,
    traceWet: traceStutterWet,
  }),
};
