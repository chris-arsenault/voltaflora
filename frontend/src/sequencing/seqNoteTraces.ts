import { emitChordArpShared } from "../engine/dsp/solversRouting";
import type { Expr, ModuleTraceContext, StateBuffer } from "../engine/dsp/types";
import { portScalar } from "../modules/dspHelpers";
import { asShared, type SeqConfig, syncSeqTable, type TimerResult } from "./seqTraces";

export type SharedStateVar = ReturnType<ModuleTraceContext["sharedState"]>;

export interface AxisResult {
  moved: Expr;
  index: Expr;
  step: Expr;
  end: Expr;
}

export interface NoteStepEnv {
  ctx: ModuleTraceContext;
  q: SeqConfig;
  orders: readonly string[];
  arpSt: StateBuffer | null;
  a: TimerResult;
  b: TimerResult | null;
  xRes: AxisResult;
  yRes: AxisResult | null;
  cellIdx: Expr;
  hit0: Expr;
  end: Expr;
  enabled: Expr;
  done0: Expr;
  live0: Expr;
  doneSt: SharedStateVar;
  liveSt: SharedStateVar;
  hasXAddr: boolean;
  gateTbl: StateBuffer | null;
}

function traceArpStepInputs(
  env: NoteStepEnv,
  evSlot: number,
  zero: Expr
): { hit: Expr; livePre: Expr; pitch: Expr; vel: Expr } {
  const { ctx, q, orders, arpSt, a } = env;
  if (ctx.n.t !== "arp" || !arpSt) {
    return { hit: env.hit0, livePre: env.live0, pitch: zero, vel: zero };
  }
  const { dsp, p } = ctx;
  const arpRes = emitChordArpShared(ctx, {
    stateSlot: arpSt.slot,
    notesSlot: ctx.inputPacketSlot("Notes", 97),
    eventSlot: evSlot,
    orderMode: Math.max(0, orders.indexOf(q.order ?? "Up")),
    latch: Boolean(q.latch),
    retrigger: Boolean(q.retrigger),
    octaves: asShared(ctx, p.Octaves),
    repeats: asShared(ctx, p.Repeats),
    inherit: asShared(ctx, p.Inherit),
    tick: env.hit0,
    reset: a.restart,
  });
  const noNotes = dsp`${arpRes.res} < -0.5 ? 1 : 0`;
  return {
    hit: dsp`${noNotes} > 0.5 ? 0 : ${env.hit0}`,
    livePre: dsp`${noNotes} > 0.5 ? 0 : ${env.live0}`,
    pitch: arpRes.pitch,
    vel: arpRes.vel,
  };
}

function traceStepSeqExtraLanes(
  ctx: ModuleTraceContext,
  q: SeqConfig,
  cellIdx: Expr,
  hit: Expr,
  zero: Expr
): Expr {
  const { dsp, n } = ctx;
  const aTbl = syncSeqTable(ctx, "sqAT", q.a ?? [0]);
  const aLat = ctx.sharedState("sqAL", 0, null);
  const nextA = dsp`${hit} > 0.5 ? ${aTbl.readAt(cellIdx)} : ${aLat.read()}`;
  aLat.write(nextA);
  ctx.setOutput("A", nextA);

  if (n.t !== "stepseq") return zero;
  const bTbl = syncSeqTable(ctx, "sqBT", q.b ?? [0]);
  const accTbl = syncSeqTable(ctx, "sqAcT", q.accent ?? [0]);
  const sldTbl = syncSeqTable(ctx, "sqSlT", q.slide ?? [0]);
  const bLat = ctx.sharedState("sqBL", 0, null);
  const accLat = ctx.sharedState("sqAcL", 0, null);
  const sldLat = ctx.sharedState("sqSlL", 0, null);
  const nB = dsp`${hit} > 0.5 ? ${bTbl.readAt(cellIdx)} : ${bLat.read()}`;
  const nAc = dsp`${hit} > 0.5 ? ${accTbl.readAt(cellIdx)} : ${accLat.read()}`;
  const slideVal = sldTbl.readAt(cellIdx);
  const nSl = dsp`${hit} > 0.5 ? ${slideVal} : ${sldLat.read()}`;
  bLat.write(nB);
  accLat.write(nAc);
  sldLat.write(nSl);
  ctx.setOutput("B", nB);
  ctx.setOutput("Accent", nAc);
  ctx.setOutput("Slide", nSl);
  return slideVal;
}

function traceStepMelodicPitchAndVel(
  ctx: ModuleTraceContext,
  q: SeqConfig,
  cellIdx: Expr,
  hit: Expr,
  hitTrig: Expr,
  evBuf: StateBuffer
): { pitch: Expr; vel: Expr } {
  const { dsp, n, p, r, sr, connected } = ctx;
  const zero = ctx.builder.constExpr(0, false);
  const one = ctx.builder.constExpr(1, false);
  const intvSt = ctx.sharedState("sqInt", 0, null);
  const glideSt = ctx.sharedState("sqGld", 0, null);
  const curPSt = ctx.sharedState("sqCurP", 60, null);
  const velSt = ctx.sharedState("sqVel", 0.8, null);

  const slideVal = traceStepSeqExtraLanes(ctx, q, cellIdx, hit, zero);
  const pTbl = syncSeqTable(ctx, "sqPT", q.pitch ?? [0]);
  const nextIntv = dsp`${hitTrig} > 0.5 ? ${pTbl.readAt(cellIdx)} : ${intvSt.read()}`;
  intvSt.write(nextIntv);

  const vCell = q.velocity ? syncSeqTable(ctx, "sqVT", q.velocity).readAt(cellIdx) : one;
  const outVel = dsp`${hitTrig} > 0.5 ? ${vCell} : ${velSt.read()}`;
  velSt.write(outVel);

  const glideSamples =
    n.t === "stepseq"
      ? dsp`${slideVal} > 0.5 ? round(${sr * 0.001} * ${asShared(ctx, p.Glide)} + 0.499999) : 0`
      : zero;
  const g0 = dsp`${hitTrig} > 0.5 ? ${glideSamples} : ${glideSt.read()}`;

  const rootBase =
    q.relative && connected.Root ? asShared(ctx, portScalar(r.Root)) : asShared(ctx, p.Base);
  const basePitch = q.relative ? rootBase : ctx.builder.constExpr(60, false);
  const rawTarget = dsp`${basePitch} + ${asShared(ctx, p.Transpose)} + ${asShared(ctx, portScalar(r.Offset))} + ${nextIntv}`;
  const targetP = dsp`clamp(${rawTarget}, 0, 127)`;
  const curP = dsp`${g0} > 0.5 ? ${curPSt.read()} + (${targetP} - ${curPSt.read()}) / ${g0} : ${targetP}`;
  curPSt.write(curP);
  glideSt.write(dsp`max(0, ${g0} - 1)`);

  evBuf.writeScalar(4, 0);
  evBuf.writeScalar(5, curP);
  evBuf.writeScalar(37, outVel);
  return { pitch: curP, vel: outVel };
}

function traceStepDuration(env: NoteStepEnv, hit: Expr): Expr {
  const { ctx, a, b, xRes, yRes } = env;
  const { dsp, n } = ctx;
  const durSt = ctx.sharedState("sqDur", 1, null);
  let stepDur = a.samples;
  if (n.t === "cartesian" && b && yRes) {
    const both = dsp`(${xRes.moved} > 0.5 ? (${yRes.moved} > 0.5 ? 1 : 0) : 0)`;
    stepDur = dsp`${both} > 0.5 ? min(${a.samples}, ${b.samples}) : (${yRes.moved} > 0.5 ? ${b.samples} : ${a.samples})`;
  }
  const dur = dsp`${hit} > 0.5 ? max(1, ${stepDur}) : ${durSt.read()}`;
  durSt.write(dur);
  return dur;
}

function traceLookaheadTie(
  env: NoteStepEnv,
  len: number,
  sub1: Expr,
  ratchets: Expr,
  zero: Expr,
  one: Expr
): Expr {
  const { ctx, q, xRes, cellIdx, gateTbl } = env;
  const { dsp, n } = ctx;
  if (n.t === "cartesian" || n.t === "arp" || !gateTbl) return zero;
  const pendBack =
    q.direction === "Pendulum" && len > 1
      ? dsp`(${xRes.step} % ${2 * len - 2}) >= ${len - 1} ? 1 : 0`
      : zero;
  const back = q.direction === "Reverse" ? one : pendBack;
  const nextCell = dsp`(${cellIdx} + (${back} > 0.5 ? -1 : 1)) % ${len}`;
  const nextG = gateTbl.readAt(nextCell);
  const isNextTie = dsp`abs(${nextG} - 2) < 0.1 ? 1 : 0`;
  return dsp`abs(${sub1} - (${ratchets} - 1)) < 0.5 ? ${isNextTie} : 0`;
}

function traceStepOneShotAndLive(
  env: NoteStepEnv,
  hitIn: Expr,
  livePreIn: Expr,
  one: Expr
): { hit: Expr; live: Expr; isTie: Expr } {
  const { ctx, q, cellIdx, end, enabled, done0 } = env;
  const { dsp, n } = ctx;
  const rngSt = ctx.sharedState("sqRng", 0, null);
  let hit = hitIn;
  let livePre = dsp`${enabled} > 0.5 ? ${livePreIn} : 0`;

  if (q.mode === "One-shot") {
    const finish = dsp`${hit} > 0.5 ? (${end} > 0.5 ? 1 : 0) : 0`;
    env.doneSt.write(dsp`${finish} > 0.5 ? 1 : ${done0}`);
    hit = dsp`${finish} > 0.5 ? 0 : ${hit}`;
    livePre = dsp`${finish} > 0.5 ? 0 : ${livePre}`;
  } else {
    env.doneSt.write(done0);
  }

  const maskTbl = n.t === "arp" ? syncSeqTable(ctx, "arpMsk", q.mask ?? [1]) : env.gateTbl!;
  const stepGate = maskTbl.readAt(cellIdx);
  const isTie = dsp`abs(${stepGate} - 2) < 0.1 ? 1 : 0`;
  const isPlay = dsp`abs(${stepGate} - 1) < 0.1 ? 1 : 0`;

  let chanceOk: Expr = one;
  if (q.chance) {
    const chTbl = syncSeqTable(ctx, "sqChn", q.chance);
    const u01 = dsp`(${rngSt.noise()} + 1) * 0.5`;
    chanceOk = dsp`${u01} < ${chTbl.readAt(cellIdx)} ? 1 : 0`;
  }
  const hitLive = dsp`${isTie} > 0.5 ? ${livePre} : (${isPlay} > 0.5 ? ${chanceOk} : 0)`;
  const live = dsp`${hit} > 0.5 ? ${hitLive} : ${livePre}`;
  env.liveSt.write(live);
  return { hit, live, isTie };
}

function writeStepEventHeader(
  ctx: ModuleTraceContext,
  evBuf: StateBuffer,
  onGate: Expr,
  trigger: Expr
): void {
  const { dsp } = ctx;
  const serialSt = ctx.sharedState("sqSer", 0, null);
  const prevEvGate = evBuf.readScalar(0);
  const evChanged = dsp`${trigger} > 0.5 ? 1 : (abs(${prevEvGate} - ${onGate}) > 0.5 ? 1 : 0)`;
  const nextSer = dsp`${trigger} > 0.5 ? ${serialSt.read()} + 1 : ${serialSt.read()}`;
  serialSt.write(nextSer);
  const evFrame = dsp`${evChanged} > 0.5 ? ${ctx.extShared("host.familyClock")} : ${evBuf.readScalar(3)}`;
  evBuf.writeScalar(0, onGate);
  evBuf.writeScalar(1, nextSer);
  evBuf.writeScalar(2, evChanged);
  evBuf.writeScalar(3, evFrame);
}

export function traceNoteSequencerOut(env: NoteStepEnv): void {
  const { ctx, q, a, cellIdx } = env;
  const { dsp, n, p, connected } = ctx;
  const len = q.size || q.length || 16;
  const zero = ctx.builder.constExpr(0, false);
  const one = ctx.builder.constExpr(1, false);
  const evBuf = ctx.stateBuffer("seqEv", 70, undefined, true);
  const ageSt = ctx.sharedState("sqAge", 0, null);
  const ratSt = ctx.sharedState("sqRat", 1, null);
  const subSt = ctx.sharedState("sqSub", 0, null);
  const tieSt = ctx.sharedState("sqTie", 0, null);

  const arp = traceArpStepInputs(env, evBuf.slot, zero);
  const { hit, live, isTie } = traceStepOneShotAndLive(env, arp.hit, arp.livePre, one);
  const dur = traceStepDuration(env, hit);

  const ratVal = q.ratchet ? syncSeqTable(ctx, "sqRatT", q.ratchet).readAt(cellIdx) : one;
  const ratchets = dsp`${hit} > 0.5 ? ${ratVal} : ${ratSt.read()}`;
  ratSt.write(ratchets);

  const tie = dsp`${hit} > 0.5 ? ${isTie} : ${tieSt.read()}`;
  tieSt.write(tie);
  const hitTrig = dsp`${hit} > 0.5 ? (${live} > 0.5 ? (${isTie} < 0.5 ? 1 : 0) : 0) : 0`;

  const melodic =
    n.t === "arp"
      ? { pitch: arp.pitch, vel: arp.vel }
      : traceStepMelodicPitchAndVel(ctx, q, cellIdx, hit, hitTrig, evBuf);

  const age0 = dsp`${hit} > 0.5 ? 0 : ${ageSt.read()}`;
  const elapsed = dsp`${age0} / max(1, ${dur})`;
  ageSt.write(dsp`${age0} + 1`);
  const useTimerPhase = n.t !== "cartesian" && !env.hasXAddr && !connected.Clock;
  const progress = dsp`(${useTimerPhase ? a.phase : elapsed}) * ${ratchets}`;

  const sub0 = dsp`${hit} > 0.5 ? 0 : ${subSt.read()}`;
  const ratTrig = dsp`${live} > 0.5 ? (${tie} < 0.5 ? (${progress} < ${ratchets} ? (floor(${progress}) > ${sub0} ? 1 : 0) : 0) : 0) : 0`;
  const sub1 = dsp`${ratTrig} > 0.5 ? ${sub0} + 1 : ${sub0}`;
  subSt.write(sub1);
  const trigger = dsp`(${hitTrig} + ${ratTrig}) > 0.5 ? 1 : 0`;

  const width = asShared(ctx, p.Width);
  const inWindow = dsp`${progress} < ${ratchets} ? ((${progress} % 1) < ${width} ? 1 : 0) : 0`;
  const lookaheadTie = traceLookaheadTie(env, len, sub1, ratchets, zero, one);
  const openCond = dsp`(${tie} + ${inWindow} + ${lookaheadTie}) > 0.5 ? 1 : 0`;
  const onGate = dsp`${live} > 0.5 ? ${openCond} : 0`;

  writeStepEventHeader(ctx, evBuf, onGate, trigger);
  ctx.setOutput("Pitch", melodic.pitch);
  ctx.setOutput("Velocity", melodic.vel);
  ctx.setOutput("Gate", onGate, { attack: trigger });
  ctx.setOutput("Trigger", trigger);
  ctx.setOutput("Event", onGate, { packetSlot: evBuf.slot });
}
