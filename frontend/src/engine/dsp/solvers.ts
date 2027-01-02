// Domain-agnostic filter, delay, table, convolver, and slab playback solver emitters.

import {
  OP_ALLPASS1_CHAIN_S1,
  OP_ALLPASS1_CHAIN_V4,
  OP_ALLPASS2_CHAIN_S1,
  OP_ALLPASS2_CHAIN_V4,
  OP_BIQUAD_S1,
  OP_BIQUAD_V4,
  OP_DELAY_READ_S1,
  OP_DELAY_READ_V4,
  OP_DELAY_WRITE_S1,
  OP_DELAY_WRITE_V4,
  OP_FDN8_S1,
  OP_FDN8_V4,
  OP_FFT_CONVOLVER_S1,
  OP_FFT_CONVOLVER_V4,
  OP_PIECEWISE_CURVE_S1,
  OP_PIECEWISE_CURVE_V4,
  OP_SAMPLE_PLAY_S1,
  OP_SAMPLE_PLAY_V4,
  OP_STFT_MORPH_S1,
  OP_STFT_MORPH_V4,
  OP_SVF_ZDF_S1,
  OP_SVF_ZDF_V4,
  OP_TABLE_LERP_S1,
  OP_TABLE_LERP_V4,
} from "../../audio/wasmAbi";
import type { DspArg, Expr, ModuleTraceContext, SignalExpr, StateBuffer } from "./types";

export * from "./solversAcoustic";

export const SVF_ZDF_STRIDE = 12;
export const SAMPLER_STATE_STRIDE = 72;
export const SAMPLER_RR_STRIDE = 10;
export const SAMPLER_CFG_HEADER = 17;
export const SAMPLER_ZONE_STRIDE = 8;
export const STFT_MORPH_STRIDE = 4 + 1024 * 3 + 513 * 2;

export function computeFdn8TotalFloats(sr: number): number {
  const preLen = Math.ceil(sr * 0.15) + 2;
  const diffTimes = [0.0047, 0.0071, 0.0097, 0.0121];
  const lineTimes = [0.0297, 0.0329, 0.0371, 0.0411, 0.0437, 0.0479, 0.0531, 0.0593];
  let total = 32 + preLen * 2;
  for (const t of diffTimes) total += Math.max(2, Math.round(t * sr));
  for (const t of lineTimes) total += Math.max(3, Math.round(t * sr) | 1);
  return total;
}

export function emitTableLerp(
  ctx: ModuleTraceContext,
  table: StateBuffer,
  pos: DspArg,
  offset = 0,
  len = table.perLaneLen - offset
): SignalExpr {
  const b = ctx.builder;
  const poly = b.currentPoly;
  const posE = b.coerceArg(pos, poly);
  const dst = b.allocReg(poly);
  b.emitOp(poly ? OP_TABLE_LERP_V4 : OP_TABLE_LERP_S1, table.slot, offset, len, posE.reg, dst);
  return b.makeExpr(poly, dst);
}

export function emitPiecewiseCurve(
  ctx: ModuleTraceContext,
  table: StateBuffer,
  pointCount: number,
  x: DspArg
): SignalExpr {
  const b = ctx.builder;
  const poly = b.currentPoly;
  const xE = b.coerceArg(x, poly);
  const dst = b.allocReg(poly);
  b.emitOp(
    poly ? OP_PIECEWISE_CURVE_V4 : OP_PIECEWISE_CURVE_S1,
    table.slot,
    pointCount,
    xE.reg,
    dst
  );
  return b.makeExpr(poly, dst);
}

export function allocDelayRing(
  ctx: ModuleTraceContext,
  tag: string,
  maxSeconds: number,
  forceShared?: boolean
): { buf: StateBuffer; cap: number } {
  const cap = Math.max(4, Math.ceil(ctx.sr * maxSeconds) + 4);
  const buf = ctx.stateBuffer(tag, cap + 1, undefined, forceShared);
  return { buf, cap };
}

export function emitDelayRead(
  ctx: ModuleTraceContext,
  ring: { buf: StateBuffer; cap: number },
  lagSamples: DspArg,
  interp: 0 | 1 | 2 = 0
): SignalExpr {
  const b = ctx.builder;
  const poly = ring.buf.poly;
  const lagE = b.coerceArg(lagSamples, poly);
  const dst = b.allocReg(poly);
  b.emitOp(
    poly ? OP_DELAY_READ_V4 : OP_DELAY_READ_S1,
    ring.buf.slot,
    ring.cap,
    lagE.reg,
    interp,
    dst
  );
  return b.makeExpr(poly, dst);
}

export function emitDelayWrite(
  ctx: ModuleTraceContext,
  ring: { buf: StateBuffer; cap: number },
  value: DspArg
): void {
  const b = ctx.builder;
  const poly = ring.buf.poly;
  const valE = b.coerceArg(value, poly);
  b.emitOp(poly ? OP_DELAY_WRITE_V4 : OP_DELAY_WRITE_S1, ring.buf.slot, ring.cap, valE.reg);
}

export function emitBiquad(
  ctx: ModuleTraceContext,
  tag: string,
  x: DspArg,
  coeffs: { b0: DspArg; b1: DspArg; b2: DspArg; a1: DspArg; a2: DspArg }
): SignalExpr {
  const b = ctx.builder;
  const poly = ctx.poly;
  const st = ctx.stateBuffer(tag, 2);
  const dst = b.allocReg(poly);
  b.emitOp(
    poly ? OP_BIQUAD_V4 : OP_BIQUAD_S1,
    st.slot,
    0,
    b.coerceArg(x, poly).reg,
    b.coerceArg(coeffs.b0, poly).reg,
    b.coerceArg(coeffs.b1, poly).reg,
    b.coerceArg(coeffs.b2, poly).reg,
    b.coerceArg(coeffs.a1, poly).reg,
    b.coerceArg(coeffs.a2, poly).reg,
    dst
  );
  return b.makeExpr(poly, dst);
}

export function emitAllpass1Chain(
  ctx: ModuleTraceContext,
  tag: string,
  stages: number,
  x: DspArg,
  k: DspArg
): SignalExpr {
  const b = ctx.builder;
  const poly = ctx.poly;
  const count = Math.max(1, Math.min(16, stages | 0));
  const st = ctx.stateBuffer(tag, count);
  const dst = b.allocReg(poly);
  b.emitOp(
    poly ? OP_ALLPASS1_CHAIN_V4 : OP_ALLPASS1_CHAIN_S1,
    st.slot,
    0,
    count,
    b.coerceArg(x, poly).reg,
    b.coerceArg(k, poly).reg,
    dst
  );
  return b.makeExpr(poly, dst);
}

export function emitHilbertBranch(
  ctx: ModuleTraceContext,
  tag: string,
  branch: 0 | 1,
  x: DspArg
): SignalExpr {
  const b = ctx.builder;
  const poly = ctx.poly;
  const st = ctx.stateBuffer(tag, 16);
  const dst = b.allocReg(poly);
  b.emitOp(
    poly ? OP_ALLPASS2_CHAIN_V4 : OP_ALLPASS2_CHAIN_S1,
    st.slot,
    0,
    branch,
    b.coerceArg(x, poly).reg,
    dst
  );
  return b.makeExpr(poly, dst);
}

export function emitSvfZdf(
  ctx: ModuleTraceContext,
  tag: string,
  args: {
    x: DspArg;
    cutHz: DspArg;
    res: DspArg;
    mode: DspArg;
    circuit: DspArg;
    warmth: DspArg;
  }
): { out: SignalExpr; high: SignalExpr; band: SignalExpr; notch: SignalExpr; st: StateBuffer } {
  const b = ctx.builder;
  const poly = ctx.poly;
  const st = ctx.stateBuffer(tag, SVF_ZDF_STRIDE);
  const dstOut = b.allocReg(poly);
  const dstHigh = b.allocReg(poly);
  const dstBand = b.allocReg(poly);
  const dstNotch = b.allocReg(poly);
  b.emitOp(
    poly ? OP_SVF_ZDF_V4 : OP_SVF_ZDF_S1,
    st.slot,
    0,
    b.coerceArg(args.x, poly).reg,
    b.coerceArg(args.cutHz, poly).reg,
    b.coerceArg(args.res, poly).reg,
    b.coerceArg(args.mode, poly).reg,
    b.coerceArg(args.circuit, poly).reg,
    b.coerceArg(args.warmth, poly).reg,
    dstOut,
    dstHigh,
    dstBand,
    dstNotch
  );
  return {
    out: b.makeExpr(poly, dstOut),
    high: b.makeExpr(poly, dstHigh),
    band: b.makeExpr(poly, dstBand),
    notch: b.makeExpr(poly, dstNotch),
    st,
  };
}

export function emitFdn8(
  ctx: ModuleTraceContext,
  tag: string,
  args: {
    inL: DspArg;
    inR: DspArg;
    preMs: DspArg;
    decayS: DspArg;
    dampAlpha: DspArg;
    width: DspArg;
  }
): { outL: SignalExpr; outR: SignalExpr } {
  const b = ctx.builder;
  const poly = ctx.poly;
  const st = ctx.stateBuffer(tag, computeFdn8TotalFloats(ctx.sr));
  const outL = b.allocReg(poly);
  const outR = b.allocReg(poly);
  b.emitOp(
    poly ? OP_FDN8_V4 : OP_FDN8_S1,
    st.slot,
    b.coerceArg(args.inL, poly).reg,
    b.coerceArg(args.inR, poly).reg,
    b.coerceArg(args.preMs, poly).reg,
    b.coerceArg(args.decayS, poly).reg,
    b.coerceArg(args.dampAlpha, poly).reg,
    b.coerceArg(args.width, poly).reg,
    outL,
    outR
  );
  return { outL: b.makeExpr(poly, outL), outR: b.makeExpr(poly, outR) };
}

export function emitStftMorph(
  ctx: ModuleTraceContext,
  tag: string,
  args: {
    inA: DspArg;
    inB: DspArg;
    mode: DspArg;
    morph: DspArg;
    body: DspArg;
    tight: DspArg;
    smooth: DspArg;
    shiftSt: DspArg;
  }
): { out: SignalExpr; peakHz: SignalExpr } {
  const b = ctx.builder;
  const poly = ctx.poly;
  const st = ctx.stateBuffer(tag, STFT_MORPH_STRIDE);
  const dstOut = b.allocReg(poly);
  const dstPeak = b.allocReg(poly);
  b.emitOp(
    poly ? OP_STFT_MORPH_V4 : OP_STFT_MORPH_S1,
    st.slot,
    b.coerceArg(args.inA, poly).reg,
    b.coerceArg(args.inB, poly).reg,
    b.coerceArg(args.mode, poly).reg,
    b.coerceArg(args.morph, poly).reg,
    b.coerceArg(args.body, poly).reg,
    b.coerceArg(args.tight, poly).reg,
    b.coerceArg(args.smooth, poly).reg,
    b.coerceArg(args.shiftSt, poly).reg,
    dstOut,
    dstPeak
  );
  return { out: b.makeExpr(poly, dstOut), peakHz: b.makeExpr(poly, dstPeak) };
}

export function emitFftConvolver(
  ctx: ModuleTraceContext,
  convIdx: number,
  slabIdSharedExpr: Expr,
  inL: DspArg,
  inR: DspArg
): { outL: SignalExpr; outR: SignalExpr } {
  const b = ctx.builder;
  const poly = ctx.poly;
  const dstL = b.allocReg(poly);
  const dstR = b.allocReg(poly);
  b.emitOp(
    poly ? OP_FFT_CONVOLVER_V4 : OP_FFT_CONVOLVER_S1,
    convIdx,
    slabIdSharedExpr.reg,
    b.coerceArg(inL, poly).reg,
    b.coerceArg(inR, poly).reg,
    dstL,
    dstR
  );
  return { outL: b.makeExpr(poly, dstL), outR: b.makeExpr(poly, dstR) };
}

export function emitSamplePlay(
  ctx: ModuleTraceContext,
  args: {
    stateBuf: StateBuffer;
    cfgBuf: StateBuffer;
    rrBuf: StateBuffer;
    trig: DspArg;
    gate: DspArg;
    attack: DspArg;
    pitch: DspArg;
    vel: DspArg;
    startCv: DspArg;
    rateCv: DspArg;
    selectCv: DspArg;
    lockSlab: DspArg;
    params: readonly DspArg[];
  }
): { l: SignalExpr; r: SignalExpr; pos: SignalExpr; end: SignalExpr } {
  const b = ctx.builder;
  const poly = args.stateBuf.poly;
  const dstL = b.allocReg(poly);
  const dstR = b.allocReg(poly);
  const dstPos = b.allocReg(poly);
  const dstEnd = b.allocReg(poly);
  const paramRegs = args.params.map((p) => b.coerceArg(p, poly).reg);
  b.emitOp(
    poly ? OP_SAMPLE_PLAY_V4 : OP_SAMPLE_PLAY_S1,
    args.stateBuf.slot,
    args.cfgBuf.slot,
    args.rrBuf.slot,
    Math.max(1, ctx.unison),
    b.coerceArg(args.trig, poly).reg,
    b.coerceArg(args.gate, poly).reg,
    b.coerceArg(args.attack, poly).reg,
    b.coerceArg(args.pitch, poly).reg,
    b.coerceArg(args.vel, poly).reg,
    b.coerceArg(args.startCv, poly).reg,
    b.coerceArg(args.rateCv, poly).reg,
    b.coerceArg(args.selectCv, poly).reg,
    b.coerceArg(args.lockSlab, poly).reg,
    ...paramRegs,
    dstL,
    dstR,
    dstPos,
    dstEnd
  );
  return {
    l: b.makeExpr(poly, dstL),
    r: b.makeExpr(poly, dstR),
    pos: b.makeExpr(poly, dstPos),
    end: b.makeExpr(poly, dstEnd),
  };
}
