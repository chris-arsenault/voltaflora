// Domain-agnostic modal, harmonic, coupled network, DFT, and shift LFSR solver emitters.

import {
  OP_COUPLED_NET_S1,
  OP_COUPLED_NET_V4,
  OP_FRAME_PUSH_S1,
  OP_SPECTRUM_S1,
  OP_HARMONIC_BANK_S1,
  OP_HARMONIC_BANK_V4,
  OP_MODAL_BANK_S1,
  OP_MODAL_BANK_V4,
  OP_SHIFT_LFSR_S1,
  OP_SHIFT_LFSR_V4,
} from "../../audio/wasmAbi";
import type { DspArg, ModuleTraceContext, SignalExpr, StateBuffer } from "./types";

export * from "./solversRouting";

export function emitModalBank(
  ctx: ModuleTraceContext,
  st: StateBuffer,
  modes: number,
  drive: DspArg,
  powerLimit = 0
): { sumIm: SignalExpr; sumRe: SignalExpr } {
  const b = ctx.builder;
  const poly = st.poly;
  const dstIm = b.allocReg(poly);
  const dstRe = b.allocReg(poly);
  b.emitOp(
    poly ? OP_MODAL_BANK_V4 : OP_MODAL_BANK_S1,
    st.slot,
    modes,
    b.coerceArg(drive, poly).reg,
    b.constIndex(powerLimit),
    dstIm,
    dstRe
  );
  return { sumIm: b.makeExpr(poly, dstIm), sumRe: b.makeExpr(poly, dstRe) };
}

export function emitHarmonicBank(
  ctx: ModuleTraceContext,
  st: StateBuffer,
  maxPartials: number,
  count: DspArg,
  sync: DspArg
): SignalExpr {
  const b = ctx.builder;
  const poly = st.poly;
  const dst = b.allocReg(poly);
  b.emitOp(
    poly ? OP_HARMONIC_BANK_V4 : OP_HARMONIC_BANK_S1,
    st.slot,
    maxPartials,
    b.coerceArg(count, poly).reg,
    b.coerceArg(sync, poly).reg,
    dst
  );
  return b.makeExpr(poly, dst);
}

export function emitCoupledNet(
  ctx: ModuleTraceContext,
  args: {
    stateBuf: StateBuffer;
    cfgBuf: StateBuffer;
    exciteSlot: number | null;
    baseHz: DspArg;
    scatter: DspArg;
    pull: DspArg;
    couple: DspArg;
    disturb: DspArg;
    inject: DspArg;
  }
): {
  sum: SignalExpr;
  tap: SignalExpr;
  east: SignalExpr;
  west: SignalExpr;
  order: SignalExpr;
} {
  const b = ctx.builder;
  const poly = args.stateBuf.poly;
  const dSum = b.allocReg(poly);
  const dTap = b.allocReg(poly);
  const dEast = b.allocReg(poly);
  const dWest = b.allocReg(poly);
  const dOrd = b.allocReg(poly);
  b.emitOp(
    poly ? OP_COUPLED_NET_V4 : OP_COUPLED_NET_S1,
    args.stateBuf.slot,
    args.cfgBuf.slot,
    args.exciteSlot === null ? 0xffffffff : args.exciteSlot,
    Math.max(1, ctx.unison),
    b.coerceArg(args.baseHz, poly).reg,
    b.coerceArg(args.scatter, poly).reg,
    b.coerceArg(args.pull, poly).reg,
    b.coerceArg(args.couple, poly).reg,
    b.coerceArg(args.disturb, poly).reg,
    b.coerceArg(args.inject, poly).reg,
    dSum,
    dTap,
    dEast,
    dWest,
    dOrd
  );
  return {
    sum: b.makeExpr(poly, dSum),
    tap: b.makeExpr(poly, dTap),
    east: b.makeExpr(poly, dEast),
    west: b.makeExpr(poly, dWest),
    order: b.makeExpr(poly, dOrd),
  };
}

export function emitFramePushShared(
  ctx: ModuleTraceContext,
  frameBuf: StateBuffer,
  src: DspArg
): SignalExpr {
  const b = ctx.builder;
  const dst = b.allocReg(false);
  b.emitOp(OP_FRAME_PUSH_S1, frameBuf.slot, b.coerceArg(src, false).reg, dst);
  return b.makeExpr(false, dst);
}

export function emitSpectrum(
  ctx: ModuleTraceContext,
  ring: StateBuffer,
  packet: StateBuffer,
  sample: DspArg
): SignalExpr {
  const b = ctx.builder;
  const dst = b.allocReg(false);
  b.emitOp(OP_SPECTRUM_S1, ring.slot, packet.slot, b.coerceArg(sample, false).reg, dst);
  return b.makeExpr(false, dst);
}

export function emitShiftLfsr(
  ctx: ModuleTraceContext,
  st: StateBuffer,
  args: {
    mode: 0 | 1;
    extClk: boolean;
    clk: DspArg;
    rst: DspArg;
    rateOrToggle: DspArg;
    len: DspArg;
    changeOrProb: DspArg;
    seed: DspArg;
  }
): [SignalExpr, SignalExpr, SignalExpr, SignalExpr] {
  const b = ctx.builder;
  const poly = st.poly;
  const d0 = b.allocReg(poly);
  const d1 = b.allocReg(poly);
  const d2 = b.allocReg(poly);
  const d3 = b.allocReg(poly);
  b.emitOp(
    poly ? OP_SHIFT_LFSR_V4 : OP_SHIFT_LFSR_S1,
    st.slot,
    args.mode,
    args.extClk ? 1 : 0,
    b.coerceArg(args.clk, poly).reg,
    b.coerceArg(args.rst, poly).reg,
    b.coerceArg(args.rateOrToggle, poly).reg,
    b.coerceArg(args.len, poly).reg,
    b.coerceArg(args.changeOrProb, poly).reg,
    b.coerceArg(args.seed, poly).reg,
    d0,
    d1,
    d2,
    d3
  );
  return [b.makeExpr(poly, d0), b.makeExpr(poly, d1), b.makeExpr(poly, d2), b.makeExpr(poly, d3)];
}
