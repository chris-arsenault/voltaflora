// Domain-agnostic cross-lane reductions, packet encoders, voice allocator, and clock/axis emitters.

import {
  OP_CHORD_ARP_S1,
  OP_EVENT_TRANSFORM_S1,
  OP_PACK_ALL_LANES,
  OP_PACK_HELD_LANES,
  OP_REDUCE_MASKED_V4_TO_S1,
  OP_SEQ_AXIS_S1,
  OP_SEQ_TIMER_S1,
  OP_VOICE_ALLOCATE_V4,
} from "../../audio/wasmAbi";
import type { DspArg, Expr, ModuleTraceContext, SignalExpr, StateBuffer } from "./types";

export function emitReduceMasked(
  ctx: ModuleTraceContext,
  args: { src: Expr; gate: Expr; key: Expr; mode: number; arg: number }
): { value: SignalExpr; selected: SignalExpr } {
  const b = ctx.builder;
  const dstVal = b.allocReg(false);
  const dstSel = b.allocReg(false);
  b.emitOp(
    OP_REDUCE_MASKED_V4_TO_S1,
    args.src.reg,
    args.gate.reg,
    args.key.reg,
    args.mode,
    args.arg,
    dstVal,
    dstSel
  );
  return { value: b.makeExpr(false, dstVal), selected: b.makeExpr(false, dstSel) };
}

export function emitPackAllLanes(
  ctx: ModuleTraceContext,
  srcPoly: Expr,
  pktBuf: StateBuffer
): SignalExpr {
  const b = ctx.builder;
  const dstCount = b.allocReg(false);
  b.emitOp(OP_PACK_ALL_LANES, srcPoly.reg, pktBuf.slot, dstCount);
  return b.makeExpr(false, dstCount);
}

export function emitPackHeldLanes(
  ctx: ModuleTraceContext,
  args: { val: Expr; gate: Expr; vel: Expr; age: Expr; pktBuf: StateBuffer }
): SignalExpr {
  const b = ctx.builder;
  const dstCount = b.allocReg(false);
  b.emitOp(
    OP_PACK_HELD_LANES,
    Math.max(1, ctx.unison),
    args.val.reg,
    args.gate.reg,
    args.vel.reg,
    args.age.reg,
    args.pktBuf.slot,
    dstCount
  );
  return b.makeExpr(false, dstCount);
}

export function emitEventTransformShared(
  ctx: ModuleTraceContext,
  args: {
    inSlot: number;
    outSlot: number;
    transpose: DspArg;
    gain: DspArg;
    minVel: DspArg;
  }
): SignalExpr {
  const b = ctx.builder;
  const dstGate = b.allocReg(false);
  b.emitOp(
    OP_EVENT_TRANSFORM_S1,
    args.inSlot,
    args.outSlot,
    b.coerceArg(args.transpose, false).reg,
    b.coerceArg(args.gain, false).reg,
    b.coerceArg(args.minVel, false).reg,
    dstGate
  );
  return b.makeExpr(false, dstGate);
}

export function emitVoiceAllocatePoly(
  ctx: ModuleTraceContext,
  args: {
    poolSlot: number;
    eventSlot: number;
    capacity: number;
    unison: number;
    stealMode: number;
  }
): { pitch: SignalExpr; vel: SignalExpr; gate: SignalExpr; trig: SignalExpr } {
  const b = ctx.builder;
  const dP = b.allocReg(true);
  const dV = b.allocReg(true);
  const dG = b.allocReg(true);
  const dT = b.allocReg(true);
  b.emitOp(
    OP_VOICE_ALLOCATE_V4,
    args.capacity,
    args.unison,
    args.stealMode,
    args.poolSlot,
    args.eventSlot,
    dP,
    dV,
    dG,
    dT
  );
  return {
    pitch: b.makeExpr(true, dP),
    vel: b.makeExpr(true, dV),
    gate: b.makeExpr(true, dG, undefined, { attack: b.makeExpr(true, dT) }),
    trig: b.makeExpr(true, dT),
  };
}

export function emitSeqTimerShared(
  ctx: ModuleTraceContext,
  args: {
    stateSlot: number;
    fixedSpan: number;
    isBeat: boolean;
    useSwing: boolean;
    useLoop: boolean;
    extConnected: boolean;
    clkIn: DspArg;
    clkPeriod: DspArg;
    rstIn: DspArg;
    launchIn: DspArg;
  }
): {
  tick: SignalExpr;
  restart: SignalExpr;
  index: SignalExpr;
  phase: SignalExpr;
  samples: SignalExpr;
} {
  const b = ctx.builder;
  const flags =
    (args.isBeat ? 1 : 0) |
    (args.useSwing ? 2 : 0) |
    (args.useLoop ? 4 : 0) |
    (args.extConnected ? 8 : 0);
  const dTick = b.allocReg(false);
  const dRest = b.allocReg(false);
  const dIdx = b.allocReg(false);
  const dPh = b.allocReg(false);
  const dSmp = b.allocReg(false);
  b.emitOp(
    OP_SEQ_TIMER_S1,
    args.stateSlot,
    ctx.transportSlot(),
    b.constIndex(args.fixedSpan),
    flags,
    b.coerceArg(args.clkIn, false).reg,
    b.coerceArg(args.clkPeriod, false).reg,
    b.coerceArg(args.rstIn, false).reg,
    b.coerceArg(args.launchIn, false).reg,
    dTick,
    dRest,
    dIdx,
    dPh,
    dSmp
  );
  return {
    tick: b.makeExpr(false, dTick),
    restart: b.makeExpr(false, dRest),
    index: b.makeExpr(false, dIdx),
    phase: b.makeExpr(false, dPh),
    samples: b.makeExpr(false, dSmp),
  };
}

export function emitSeqAxisShared(
  ctx: ModuleTraceContext,
  args: {
    stateSlot: number;
    gateSlot: number | null;
    rowOffset: DspArg;
    len: number;
    dir: number;
    addrMode: 0 | 1 | 2;
    clocked: boolean;
    addr: DspArg;
    advance: DspArg;
    reset: DspArg;
  }
): { moved: SignalExpr; index: SignalExpr; step: SignalExpr; end: SignalExpr } {
  const b = ctx.builder;
  const dMoved = b.allocReg(false);
  const dIndex = b.allocReg(false);
  const dStep = b.allocReg(false);
  const dEnd = b.allocReg(false);
  b.emitOp(
    OP_SEQ_AXIS_S1,
    args.stateSlot,
    args.gateSlot === null ? 0xffffffff : args.gateSlot,
    args.len,
    b.coerceArg(args.rowOffset, false).reg,
    args.dir,
    args.addrMode,
    args.clocked ? 1 : 0,
    b.coerceArg(args.addr, false).reg,
    b.coerceArg(args.advance, false).reg,
    b.coerceArg(args.reset, false).reg,
    dMoved,
    dIndex,
    dStep,
    dEnd
  );
  return {
    moved: b.makeExpr(false, dMoved),
    index: b.makeExpr(false, dIndex),
    step: b.makeExpr(false, dStep),
    end: b.makeExpr(false, dEnd),
  };
}

export function emitChordArpShared(
  ctx: ModuleTraceContext,
  args: {
    stateSlot: number;
    notesSlot: number;
    eventSlot: number;
    orderMode: number;
    latch: boolean;
    retrigger: boolean;
    octaves: DspArg;
    repeats: DspArg;
    inherit: DspArg;
    tick: DspArg;
    reset: DspArg;
  }
): { res: SignalExpr; pitch: SignalExpr; vel: SignalExpr } {
  const b = ctx.builder;
  const flags = (args.latch ? 1 : 0) | (args.retrigger ? 2 : 0);
  const dRes = b.allocReg(false);
  const dPitch = b.allocReg(false);
  const dVel = b.allocReg(false);
  b.emitOp(
    OP_CHORD_ARP_S1,
    args.stateSlot,
    args.notesSlot,
    args.eventSlot,
    args.orderMode,
    flags,
    b.coerceArg(args.octaves, false).reg,
    b.coerceArg(args.repeats, false).reg,
    b.coerceArg(args.inherit, false).reg,
    b.coerceArg(args.tick, false).reg,
    b.coerceArg(args.reset, false).reg,
    dRes,
    dPitch,
    dVel
  );
  return {
    res: b.makeExpr(false, dRes),
    pitch: b.makeExpr(false, dPitch),
    vel: b.makeExpr(false, dVel),
  };
}
