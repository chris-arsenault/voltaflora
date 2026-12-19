import { emitSeqAxisShared } from "../engine/dsp/solversRouting";
import type { Expr, ModuleTraceContext, StateBuffer } from "../engine/dsp/types";
import { portScalar } from "../modules/dspHelpers";
import { type AxisResult, type SharedStateVar, traceNoteSequencerOut } from "./seqNoteTraces";
import {
  asShared,
  readTransport,
  type SeqConfig,
  syncSeqTable,
  type TimerResult,
  traceCvSeqOut,
  traceSeqSwitchOut,
  traceTimer,
} from "./seqTraces";

type AddrMode = 0 | 1 | 2;

function resolveAddrMode(
  connected: Readonly<Record<string, boolean>>,
  upstreamDomains: Readonly<Record<string, string>>,
  portName: string,
  enabled = true
): AddrMode {
  if (!enabled || !connected[portName]) return 0;
  return upstreamDomains[portName] === "integer" ? 1 : 2;
}

interface StepEnableState {
  high: Expr;
  rise: Expr;
  launch: Expr;
  isRun: Expr;
}

function traceStepLaunchState(
  ctx: ModuleTraceContext,
  q: SeqConfig,
  highSt: SharedStateVar,
  arpSt: StateBuffer | null,
  zero: Expr,
  one: Expr
): StepEnableState {
  const { dsp, n, r, connected } = ctx;
  const running = readTransport(ctx, 0);
  const isRun = dsp`${running} > 0.5 ? 1 : 0`;
  const high = connected.Run ? dsp`${asShared(ctx, portScalar(r.Run))} > 0 ? 1 : 0` : one;
  const prevHigh = highSt.read();
  const rise = dsp`${high} > 0.5 ? (${prevHigh} < 0.5 ? 1 : 0) : 0`;
  highSt.write(high);

  let launch: Expr = zero;
  if (q.mode === "One-shot" || q.mode === "Retrigger") {
    launch = rise;
  } else if (n.t === "arp" && q.retrigger && arpSt) {
    const notesCnt = asShared(ctx, portScalar(r.Notes));
    launch = dsp`${notesCnt} > 0.5 ? (${arpSt.readScalar(0)} < 0.5 ? 1 : 0) : 0`;
  }
  return { high, rise, launch, isRun };
}

function readOptionalAddr(ctx: ModuleTraceContext, portName: string, zero: Expr): Expr {
  return ctx.connected[portName] ? asShared(ctx, portScalar(ctx.r[portName])) : zero;
}

function traceYAxisIfGrid(
  ctx: ModuleTraceContext,
  len: number,
  yDir: number,
  b: TimerResult | null,
  yAxBuf: StateBuffer | null,
  enabled: Expr,
  zero: Expr
): { yRes: AxisResult | null; yAddrMode: AddrMode } {
  const grid = ctx.n.t === "cartesian";
  const yAddrMode = resolveAddrMode(ctx.connected, ctx.upstreamDomains, "YAddr", grid);
  if (!grid || !b || !yAxBuf) return { yRes: null, yAddrMode };
  const yRes = emitSeqAxisShared(ctx, {
    stateSlot: yAxBuf.slot,
    gateSlot: null,
    rowOffset: 0,
    len,
    dir: yDir,
    addrMode: yAddrMode,
    clocked: Boolean(ctx.connected.YClock),
    addr: readOptionalAddr(ctx, "YAddr", zero),
    advance: ctx.dsp`${enabled} > 0.5 ? ${b.tick} : 0`,
    reset: b.restart,
  });
  return { yRes, yAddrMode };
}

function combineAxesSignals(
  ctx: ModuleTraceContext,
  xRes: AxisResult,
  xAddrMode: AddrMode,
  yRes: AxisResult | null,
  yAddrMode: AddrMode,
  enabled: Expr
) {
  const { dsp, builder } = ctx;
  const one = builder.constExpr(1, false);
  const xValid = xAddrMode > 0 ? one : dsp`${xRes.step} >= 0 ? 1 : 0`;
  if (!yRes) {
    const hit0 = dsp`${enabled} > 0.5 ? (${xRes.moved} > 0.5 ? ${xValid} : 0) : 0`;
    return { hit0, end: xRes.end, cellIdx: xRes.index };
  }
  const yValid = yAddrMode > 0 ? one : dsp`${yRes.step} >= 0 ? 1 : 0`;
  const anyMoved = dsp`(${xRes.moved} + ${yRes.moved}) > 0.5 ? 1 : 0`;
  const anyValid = dsp`(${xValid} + ${yValid}) > 0.5 ? 1 : 0`;
  const hit0 = dsp`${enabled} > 0.5 ? (${anyMoved} > 0.5 ? ${anyValid} : 0) : 0`;
  const end = dsp`(${xRes.end} + ${yRes.end}) > 0.5 ? 1 : 0`;
  const cellIdx = dsp`${yRes.index} * 8 + ${xRes.index}`;
  return { hit0, end, cellIdx };
}

interface AxesEvalArgs {
  ctx: ModuleTraceContext;
  len: number;
  dir: number;
  yDir: number;
  a: TimerResult;
  b: TimerResult | null;
  launch: Expr;
  enabled: Expr;
  advEnable: Expr;
  xAxBuf: StateBuffer;
  yAxBuf: StateBuffer | null;
  gateTbl: StateBuffer | null;
}

function traceStepAxes(args: AxesEvalArgs) {
  const { ctx, len, dir, yDir, a, b, launch, enabled, advEnable, xAxBuf, yAxBuf, gateTbl } = args;
  const { dsp, n, connected, upstreamDomains, builder } = ctx;
  const grid = n.t === "cartesian";
  const zero = builder.constExpr(0, false);

  const { yRes, yAddrMode } = traceYAxisIfGrid(ctx, len, yDir, b, yAxBuf, enabled, zero);
  const xAddrKey = grid ? "XAddr" : "Address";
  const xAddrMode = resolveAddrMode(connected, upstreamDomains, xAddrKey, true);
  const xClkConn = Boolean(connected[grid ? "XClock" : "Clock"]);
  const xTick = xClkConn ? a.tick : dsp`(${a.tick} + ${launch}) > 0.5 ? 1 : 0`;

  const xRes = emitSeqAxisShared(ctx, {
    stateSlot: xAxBuf.slot,
    gateSlot: gateTbl ? gateTbl.slot : null,
    rowOffset: yRes ? dsp`${yRes.index} * 8` : 0,
    len,
    dir,
    addrMode: xAddrMode,
    clocked: xClkConn,
    addr: readOptionalAddr(ctx, xAddrKey, zero),
    advance: dsp`${advEnable} > 0.5 ? ${xTick} : 0`,
    reset: a.restart,
  });

  const combined = combineAxesSignals(ctx, xRes, xAddrMode, yRes, yAddrMode, enabled);
  return { xRes, yRes, xAddrMode, ...combined };
}

function publishAxisIndexOutputs(
  ctx: ModuleTraceContext,
  len: number,
  xRes: AxisResult,
  yRes: AxisResult | null,
  end: Expr
): void {
  if (yRes) {
    ctx.setOutput("X", xRes.index);
    ctx.setOutput("Y", yRes.index);
    ctx.setOutput("Index", ctx.dsp`${yRes.index} * ${len} + ${xRes.index}`);
  } else {
    ctx.setOutput("Index", xRes.index);
  }
  ctx.setOutput("End", end);
}

interface StepStateVars {
  highSt: SharedStateVar;
  doneSt: SharedStateVar;
  liveSt: SharedStateVar;
  actSt: SharedStateVar;
  xAxBuf: StateBuffer;
  yAxBuf: StateBuffer | null;
  arpSt: StateBuffer | null;
  gateTbl: StateBuffer | null;
}

function allocStepStateVars(ctx: ModuleTraceContext, q: SeqConfig, grid: boolean): StepStateVars {
  return {
    highSt: ctx.sharedState("sqHi", 0, null),
    doneSt: ctx.sharedState("sqDn", 0, null),
    liveSt: ctx.sharedState("sqLv", 0, null),
    actSt: ctx.sharedState("sqAc", 0, null),
    xAxBuf: ctx.stateBuffer("sqXAx", 6, undefined, true),
    yAxBuf: grid ? ctx.stateBuffer("sqYAx", 6, undefined, true) : null,
    arpSt: ctx.n.t === "arp" ? ctx.stateBuffer("arpSt", 104, undefined, true) : null,
    gateTbl: q.gate ? syncSeqTable(ctx, "sqGtT", q.gate) : null,
  };
}

function resolveEnabledAndAdvance(
  ctx: ModuleTraceContext,
  q: SeqConfig,
  st: StepEnableState,
  a: TimerResult,
  sv: StepStateVars
) {
  const { dsp } = ctx;
  const done0 = dsp`${a.restart} > 0.5 ? 0 : ${sv.doneSt.read()}`;
  const live0 = dsp`${a.restart} > 0.5 ? 0 : ${sv.liveSt.read()}`;
  const act0 = dsp`${a.restart} > 0.5 ? ${st.high} : ${sv.actSt.read()}`;
  const act1 = q.mode === "One-shot" ? dsp`${st.rise} > 0.5 ? 1 : ${act0}` : act0;
  sv.actSt.write(act1);

  const enabled =
    q.mode === "One-shot"
      ? dsp`${st.isRun} > 0.5 ? (${act1} > 0.5 ? (${done0} < 0.5 ? 1 : 0) : 0) : 0`
      : dsp`${st.isRun} > 0.5 ? ${st.high} : 0`;
  const advEnable = q.mode === "Free" ? st.isRun : enabled;
  return { done0, live0, enabled, advEnable };
}

export function traceSteps(
  ctx: ModuleTraceContext,
  times: Readonly<Record<string, number>>,
  directions: readonly string[],
  orders: readonly string[]
): void {
  const { n, builder } = ctx;
  const q = n.seq as SeqConfig;
  const grid = n.t === "cartesian";
  const len = q.size || q.length || q.count || 16;
  const dir = Math.max(0, directions.indexOf(q.direction ?? "Forward"));
  const yDir = grid ? Math.max(0, directions.indexOf(q.yDirection ?? "Forward")) : 0;
  const sv = allocStepStateVars(ctx, q, grid);

  builder.beginSampleSegment(false, () => {
    const zero = builder.constExpr(0, false);
    const one = builder.constExpr(1, false);
    const st = traceStepLaunchState(ctx, q, sv.highSt, sv.arpSt, zero, one);
    const a = traceTimer(
      ctx,
      times,
      "sqTx",
      grid ? "XClock" : "Clock",
      grid ? "XReset" : "Reset",
      "rate",
      st.launch
    );
    const b = grid ? traceTimer(ctx, times, "sqTy", "YClock", "YReset", "yRate", zero) : null;
    const { done0, live0, enabled, advEnable } = resolveEnabledAndAdvance(ctx, q, st, a, sv);

    const ax = traceStepAxes({
      ctx,
      len,
      dir,
      yDir,
      a,
      b,
      launch: st.launch,
      enabled,
      advEnable,
      xAxBuf: sv.xAxBuf,
      yAxBuf: sv.yAxBuf,
      gateTbl: sv.gateTbl,
    });
    publishAxisIndexOutputs(ctx, len, ax.xRes, ax.yRes, ax.end);

    if (n.t === "seqswitch") return traceSeqSwitchOut(ctx, ax.cellIdx);
    if (n.t === "cvseq") return traceCvSeqOut(ctx, ax.cellIdx, ax.hit0, a.phase, ax.xAddrMode > 0);
    traceNoteSequencerOut({
      ctx,
      q,
      orders,
      arpSt: sv.arpSt,
      a,
      b,
      xRes: ax.xRes,
      yRes: ax.yRes,
      cellIdx: ax.cellIdx,
      hit0: ax.hit0,
      end: ax.end,
      enabled,
      done0,
      live0,
      doneSt: sv.doneSt,
      liveSt: sv.liveSt,
      hasXAddr: ax.xAddrMode > 0,
      gateTbl: sv.gateTbl,
    });
  });
}
