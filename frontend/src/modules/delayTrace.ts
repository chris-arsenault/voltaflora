import { allocDelayRing, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { DspArg, Expr, ModuleTraceContext } from "../engine/dsp/types";
import { delayLayout } from "./delayLayout";
import { DIVISION_BEATS, divisions, secondsFor } from "./divisions";
import { portStereo } from "./dspHelpers";

const TAU = 2 * Math.PI;
const FADE_SECONDS = 0.018;
const FREE_SECONDS = 1;
/** How quickly the motor or the clock reaches a new speed. */
const TAPE_INERTIA = 0.09;
const BBD_INERTIA = 0.006;
export const TONE_TOP = 20000;

type Ring = ReturnType<typeof allocDelayRing>;

/** One play head. Its parts run once for all voices unless a control differs by voice. */
interface HeadContext {
  ctx: ModuleTraceContext;
  tag: string;
  poly: boolean;
  seconds: number;
  target: Expr;
  first: Expr;
  moving: Expr;
  state(
    name: string,
    initial?: number,
    bind?: string | null
  ): ReturnType<ModuleTraceContext["state"]>;
}

const zero = () => 0;

/** Runs only the arm for the current Type, or picks between arms that differ by voice. */
function byType(
  ctx: ModuleTraceContext,
  clean: () => DspArg,
  tape: () => DspArg,
  bbd: () => DspArg
): Expr {
  const { dsp, p } = ctx;
  const b = ctx.builder;
  if (p.Type.poly)
    return dsp`${p.Type} < 0.5 ? ${clean()} : (${p.Type} < 1.5 ? ${tape()} : ${bbd()})`;
  return b.emitLazyGtS1(
    p.Type,
    b.constExpr(0.5, false),
    () => b.emitLazyGtS1(b.constExpr(1.5, false), p.Type, tape, bbd),
    clean
  );
}

/** Clean fades to a second tap at the new time, so its pitch never moves. */
function traceFade({ ctx, state, target, first }: HeadContext) {
  const { dsp, sr } = ctx;
  const curSt = state("cur");
  const prevSt = state("prev");
  const fadeSt = state("fade", 1);
  const cur0 = dsp`${first} > 0.5 ? ${target} : ${curSt.read()}`;
  const prev0 = dsp`${first} > 0.5 ? ${target} : ${prevSt.read()}`;
  const fade0 = fadeSt.read();
  const start = dsp`abs(${cur0} - ${target}) > 1e-9 ? (${fade0} >= 1 ? 1 : 0) : 0`;
  const cur = dsp`${start} > 0.5 ? ${target} : ${cur0}`;
  const prev = dsp`${start} > 0.5 ? ${cur0} : ${prev0}`;
  const fade = dsp`${start} > 0.5 ? 0 : ${fade0}`;
  const next = dsp`${fade} < 1 ? min(1, ${fade} + ${1 / (FADE_SECONDS * sr)}) : 1`;
  curSt.write(cur);
  prevSt.write(prev);
  fadeSt.write(next);
  return { cur, prev, fade, next };
}

/**
 * Tape and BBD play back what is already stored. Sound recorded at one speed and
 * read at another is transposed until all of it has passed the head. Speed is
 * held as the lag it gives once settled, and `history` keeps the speed that each
 * stored sample was recorded at.
 */
function traceGlide({ ctx, tag, poly, seconds, state, target, first, moving }: HeadContext) {
  const { dsp, p, sr } = ctx;
  const b = ctx.builder;
  const speedSt = state("speed");
  const glideSt = state("glide");
  const history = allocDelayRing(ctx, `${tag}:history`, seconds, !poly);
  const approach = (inertia: number) => 1 - Math.exp(-1 / (inertia * sr));
  const varispeed = () => {
    const alpha = dsp`${p.Type} > 1.5 ? ${approach(BBD_INERTIA)} : ${approach(TAPE_INERTIA)}`;
    const speed0 = dsp`${first} > 0.5 ? ${target} : ${speedSt.read()}`;
    const glide0 = dsp`${first} > 0.5 ? ${target} : ${glideSt.read()}`;
    const speed = dsp`${speed0} + ${alpha} * (${target} - ${speed0})`;
    const stored = emitDelayRead(ctx, history, glide0, 0);
    const recorded = dsp`${stored} > 0 ? ${stored} : ${speed}`;
    // Rounding must not leave the head off its mark once the speed is steady.
    const settle = dsp`abs(${recorded} - ${speed}) < 0.0005 * ${speed} ? ${2 / sr} : 0`;
    const next = dsp`clamp(${glide0} + 1 - ${recorded} / ${speed} + ${settle} * (${speed} - ${glide0}), 1, ${Math.ceil(seconds * sr)})`;
    emitDelayWrite(ctx, history, poly ? dsp`${moving} > 0.5 ? ${speed} : ${target}` : speed);
    speedSt.write(poly ? dsp`${moving} > 0.5 ? ${speed} : ${target}` : speed);
    glideSt.write(poly ? dsp`${moving} > 0.5 ? ${next} : ${target}` : next);
    return next;
  };
  const parked = () => {
    emitDelayWrite(ctx, history, target);
    speedSt.write(target);
    glideSt.write(target);
    return target;
  };
  const glide = poly
    ? varispeed()
    : b.emitLazyGtS1(moving, b.constExpr(0.5, false), varispeed, parked);
  return { glide, speed: speedSt.read() };
}

/** Wow, flutter and the darkening of the medium. A longer BBD delay runs a slower clock. */
function traceMedium({ ctx, state }: HeadContext, speed: Expr, driftOffset: number) {
  const { dsp, p, sr } = ctx;
  const wowSt = state("wow", driftOffset);
  const flutterSt = state("flutter", driftOffset);
  const clockSt = state("clock");
  const tapeDrift = () => {
    const wow = dsp`(${wowSt.read()} + ${0.47 / sr}) % 1`;
    const flutter = dsp`(${flutterSt.read()} + ${6.27 / sr}) % 1`;
    wowSt.write(wow);
    flutterSt.write(flutter);
    return dsp`min(0.018 * ${speed}, ${0.003 * sr}) * ${p.Age} * (sinTurns(${wow}) + 0.12 * sinTurns(${flutter}))`;
  };
  const clockRate = () => dsp`min(1, (4096 - 3072 * ${p.Age}) / max(1, ${speed}))`;
  const tick = () => {
    const phase = dsp`${clockSt.read()} + ${clockRate()}`;
    const ticked = dsp`${phase} >= 1 ? 1 : 0`;
    clockSt.write(dsp`${phase} - ${ticked}`);
    return ticked;
  };
  return {
    drift: byType(ctx, zero, tapeDrift, zero),
    alpha: byType(
      ctx,
      zero,
      () => dsp`1 - exp(${-TAU / sr} * (15500 - 13200 * ${p.Age}))`,
      () => dsp`1 - exp(${-TAU / sr} * min(15000, ${0.35 * sr} * ${clockRate()}))`
    ),
    gain: dsp`${p.Type} > 1.5 ? 1 + ${p.Age} : 1 + 2.8 * ${p.Age}`,
    clocked: byType(ctx, zero, zero, tick),
  };
}

interface HeadPosition {
  poly: boolean;
  at: Expr;
  old: Expr;
  settled: Expr;
  fade: Expr;
  medium: ReturnType<typeof traceMedium>;
}

function traceHead(
  ctx: ModuleTraceContext,
  tag: string,
  source: { poly: boolean; lagOf: () => Expr },
  seconds: number,
  driftOffset: number
): HeadPosition {
  const { dsp, p, sr } = ctx;
  const poly = ctx.poly && (source.poly || p.Type.poly || p.Age.poly);
  const state: HeadContext["state"] = (name, initial = 0, bind = null) =>
    (poly ? ctx.state : ctx.sharedState)(`${tag}:${name}`, initial, bind);
  let head!: HeadPosition;
  ctx.builder.beginSampleSegment(poly, () => {
    const target = source.lagOf();
    const initSt = state("init");
    const first = dsp`${initSt.read()} < 0.5 ? 1 : 0`;
    initSt.write(1);
    const moving = dsp`${p.Type} > 0.5 ? 1 : 0`;
    const parts: HeadContext = { ctx, tag, poly, seconds, target, first, moving, state };
    const { cur, prev, fade, next } = traceFade(parts);
    const { glide, speed } = traceGlide(parts);
    const position = dsp`${moving} > 0.5 ? ${glide} : ${cur}`;
    state("lag", 0, tag === "left" ? "lag" : null).write(position);
    const medium = traceMedium(parts, dsp`${moving} > 0.5 ? ${speed} : ${cur}`, driftOffset);
    head = {
      poly,
      at: dsp`clamp(${position} + ${medium.drift}, 1, ${Math.ceil(seconds * sr)})`,
      old: dsp`max(1, ${prev})`,
      settled: dsp`${moving} > 0.5 ? 1 : (${fade} >= 1 ? 1 : 0)`,
      fade: next,
      medium,
    };
  });
  return head;
}

function readHead(ctx: ModuleTraceContext, head: HeadPosition, ring: Ring, side: string): Expr {
  const { dsp, p } = ctx;
  const b = ctx.builder;
  const { alpha, gain, clocked } = head.medium;
  const sample = emitDelayRead(ctx, ring, head.at, 0);
  const crossfade = () =>
    dsp`lerp(${emitDelayRead(ctx, ring, head.old, 0)}, ${sample}, ${head.fade})`;
  const played = head.poly
    ? dsp`${head.settled} > 0.5 ? ${sample} : ${crossfade()}`
    : b.emitLazyGtS1(head.settled, b.constExpr(0.5, false), () => sample, crossfade);

  const lowSt = ctx.state(`${side}:low`, 0, null);
  const heldSt = ctx.state(`${side}:held`, 0, null);
  const smoothSt = ctx.state(`${side}:smooth`, 0, null);
  const clean = () => played;
  const tape = () => {
    const low = dsp`${lowSt.read()} + ${alpha} * (${played} - ${lowSt.read()})`;
    lowSt.write(low);
    return dsp`tanh(${low} * ${gain}) / ${gain}`;
  };
  const bbd = (driven: Expr) => {
    const held = dsp`${clocked} > 0.5 ? ${driven} : ${heldSt.read()}`;
    const smooth = dsp`${smoothSt.read()} + ${alpha} * (${held} - ${smoothSt.read()})`;
    heldSt.write(held);
    smoothSt.write(smooth);
    return smooth;
  };
  if (!p.Type.poly) return byType(ctx, clean, tape, () => bbd(tape()));
  // Voices of different types run side by side, so every arm steps its state.
  const driven = tape();
  const smooth = bbd(driven);
  return byType(
    ctx,
    clean,
    () => driven,
    () => smooth
  );
}

function lagSource(ctx: ModuleTraceContext, sync: boolean, right: boolean) {
  const { dsp, p, sr } = ctx;
  if (!sync) {
    const time = right ? p.TimeR : p.Time;
    return { poly: time.poly, lagOf: () => dsp`${time} * ${sr / 1000}` };
  }
  const division = right ? p.DivisionR : p.Division;
  const count = DIVISION_BEATS.length;
  const beats = ctx.stateBuffer("__divBeats", count, DIVISION_BEATS, true);
  return {
    poly: division.poly,
    lagOf: () =>
      dsp`(${sr * 60} * ${beats.readAt(division, 0, count)}) / max(1, ${ctx.extShared("host.bpm")})`,
  };
}

/** What each line records again. Only the repeats saturate, so 100% holds without running away. */
function repeater(ctx: ModuleTraceContext) {
  const { dsp, p, sr } = ctx;
  const toneTop = 1 - Math.exp((-TAU * TONE_TOP) / sr);
  let alpha!: Expr;
  ctx.builder.beginSampleSegment(p.Tone.poly, () => {
    alpha = dsp`(1 - exp(${-TAU / sr} * ${p.Tone})) * ${1 / toneTop}`;
  });
  return (side: string, wet: Expr) => {
    const lowSt = ctx.state(`${side}:tone`, 0, null);
    const low = dsp`${lowSt.read()} + ${alpha} * (${wet} - ${lowSt.read()})`;
    lowSt.write(low);
    return dsp`tanh(${low} * ${p.Feedback})`;
  };
}

export function traceDelay(ctx: ModuleTraceContext): void {
  const { dsp, n, p, r } = ctx;
  const { sync, split, sides } = delayLayout(n, ctx.upstreamDomains.In);
  const dry = portStereo(ctx, r.In);
  const seconds = sync ? secondsFor(divisions.length - 1, 35) + 0.02 : FREE_SECONDS;
  const leftHead = traceHead(ctx, "left", lagSource(ctx, sync, false), seconds, 0);
  const repeat = repeater(ctx);
  const ringL = allocDelayRing(ctx, "ringL", seconds);
  const wetL = readHead(ctx, leftHead, ringL, "left");
  if (!sides) {
    emitDelayWrite(ctx, ringL, dsp`${dry.mono} + ${repeat("left", wetL)}`);
    const out = dsp`lerp(${dry.mono}, ${wetL}, ${p.Mix})`;
    ctx.setOutput("Out", out);
    ctx.setStereoOutput("Pair", out, out, out);
    return;
  }

  const rightHead = split
    ? traceHead(ctx, "right", lagSource(ctx, sync, true), seconds, 0.17)
    : leftHead;
  const ringR = allocDelayRing(ctx, "ringR", seconds);
  const wetR = readHead(ctx, rightHead, ringR, "right");
  // Ping pong feeds the whole input to the left line and swaps every repeat.
  const ping = dsp`${p.PingPong} > 0.5 ? 1 : 0`;
  const cross = dsp`max(${ping}, ${p.Cross})`;
  const inL = dsp`lerp(${dry.l}, ${dry.mono}, ${ping})`;
  const inR = dsp`lerp(${dry.r}, 0, ${ping})`;
  const backL = repeat("left", dsp`lerp(${wetL}, ${wetR}, ${cross})`);
  const backR = repeat("right", dsp`lerp(${wetR}, ${wetL}, ${cross})`);
  emitDelayWrite(ctx, ringL, dsp`${inL} + ${backL}`);
  emitDelayWrite(ctx, ringR, dsp`${inR} + ${backR}`);
  const outL = dsp`lerp(${dry.l}, ${wetL}, ${p.Mix})`;
  const outR = dsp`lerp(${dry.r}, ${wetR}, ${p.Mix})`;
  const mono = dsp`(${outL} + ${outR}) * 0.5`;
  ctx.setOutput("Out", mono);
  ctx.setStereoOutput("Pair", outL, outR, mono);
}
