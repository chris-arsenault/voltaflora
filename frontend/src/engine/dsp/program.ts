import type { Parameter } from "../model";
import type { BlockTask } from "./blockTasks";
import type { StateView } from "./stateViews";
import {
  REDUCE_SUM,
  SEG_POLY_SAMPLE,
  SEG_POLY_TICK16,
  SEG_SHARED_SAMPLE,
  SEG_SHARED_TICK16,
} from "../../audio/wasmAbi";
import {
  OP_ELSE,
  OP_END,
  OP_EXTRACT_LANE_TO_S1,
  OP_IF_GT_S1,
  OP_REDUCE_V4_TO_S1,
  OP_SPLAT_S1_TO_V4,
  OP_VOICE_INDEX_V4,
  OP_WRITE_LANE_FROM_S1,
  S1_BINARY_BASE,
  S1_SELECT_BASE,
  S1_TERNARY_BASE,
  S1_UNARY_BASE,
  UNARY_MOVE,
  V4_BINARY_BASE,
  V4_SELECT_BASE,
  V4_TERNARY_BASE,
  V4_UNARY_BASE,
} from "./ops";
import {
  analogCircuitToIndex,
  buildAnalogControlGroup,
  type CompiledModRoute,
  encodeParameterEntry,
  fnv1a64,
  type ModRouteInput,
} from "./paramEncoding";
import {
  type ParamEntry,
  type SegmentRecord,
  serializeProgramTape,
  type StateEntry,
} from "./programSerialize";
import { createStateBuffer, createStateVar } from "./programState";
import type {
  AnalogSlotGroup,
  CompiledProgramTape,
  DspArg,
  Expr,
  LiveAnalogExprs,
  NetworkStateBinding,
  ParamExpr,
  PortOutputMeta,
  SignalExpr,
  SignalRegMeta,
  StateBuffer,
  StatePropertyBinding,
  StateVar,
} from "./types";

export { analogCircuitToIndex, type ModRouteInput };

interface SegmentBuffer extends SegmentRecord {
  splatCache: Map<number, SignalExpr>;
}

const UNIT_SPEC: Parameter = [0, 1, 0, ""];

export class ProgramBuilder {
  readonly sr: number;
  readonly partTag: string;
  readonly activeLanes: number;
  numV4 = 0;
  numS1 = 0;
  readonly consts: number[] = [];
  private readonly constMap = new Map<number, number>();
  private readonly globalConstCache = new Map<number, SignalExpr>();
  /** Values of registers that hold constants, by register index. */
  readonly constS1 = new Map<number, number>();
  readonly constV4 = new Map<number, number>();
  readonly states: StateEntry[] = [];
  readonly params: ParamEntry[] = [];
  readonly modDepthConsts: number[] = [];
  readonly modGroups: Array<{ paramIdx: number; routes: CompiledModRoute[] }> = [];
  readonly segments: SegmentBuffer[] = [];
  readonly convolverKeys: Array<[number, number]> = [];
  private currentSeg: SegmentBuffer | null = null;
  sharedTransportSlot = -1;

  readonly paramSlots = new Map<string, number>();
  readonly bypassSlots = new Map<string, number>();
  readonly analogSlots = new Map<string, AnalogSlotGroup>();
  readonly liveTables = new Map<string, number>();
  readonly signalRegs = new Map<string, SignalRegMeta>();
  readonly stateBindings: StatePropertyBinding[] = [];
  readonly networkBindings: NetworkStateBinding[] = [];
  readonly meterSlots = new Map<string, { slot: number; offset: number }>();
  readonly blockTasks: BlockTask[] = [];

  constructor(sr: number, activeLanes = 4, partTag = "main") {
    this.sr = sr;
    this.activeLanes = Math.max(1, Math.min(32, activeLanes));
    this.partTag = partTag;
  }

  constIndex(value: number): number {
    const normalized = Object.is(value, -0) ? 0 : value;
    const existing = this.constMap.get(normalized);
    if (existing !== undefined) return existing;
    const idx = this.consts.length;
    this.consts.push(normalized);
    this.constMap.set(normalized, idx);
    return idx;
  }

  allocReg(poly: boolean): number {
    return poly ? this.numV4++ : this.numS1++;
  }

  makeExpr(poly: boolean, reg: number, constValue?: number, meta?: object): SignalExpr {
    const base: SignalExpr =
      constValue !== undefined
        ? { kind: "expr", poly, reg, constValue }
        : { kind: "expr", poly, reg };
    return meta ? Object.assign(base, meta) : base;
  }

  withMeta(expr: Expr, meta?: PortOutputMeta): SignalExpr {
    const atk = meta?.attack !== undefined ? this.coerceArg(meta.attack, expr.poly) : undefined;
    const per = meta?.period !== undefined ? this.coerceArg(meta.period, expr.poly) : undefined;
    const m = {
      attack: atk,
      period: per,
      packetSlot: meta?.packetSlot,
      selectedSlot: meta?.selectedSlot,
    };
    return this.makeExpr(
      expr.poly,
      expr.reg,
      "constValue" in expr ? expr.constValue : undefined,
      m
    );
  }

  get currentPoly(): boolean {
    return this.activeSegment().poly;
  }

  private activeSegment(): SegmentBuffer {
    if (!this.currentSeg) throw new Error("DSP emission requires an active segment.");
    return this.currentSeg;
  }

  private flushSegment(): void {
    if (this.currentSeg && this.currentSeg.ops.length > 0) this.segments.push(this.currentSeg);
    this.currentSeg = null;
  }

  private startSegment(kind: number, poly: boolean, guards: Expr[] = []): void {
    const guardS1: number[] = [];
    const guardV4: number[] = [];
    for (const g of guards) (g.poly ? guardV4 : guardS1).push(g.reg);
    this.currentSeg = {
      kind,
      poly,
      guardS1,
      guardV4,
      ops: [],
      splatCache: new Map(),
    };
  }

  ensureSampleScope(poly: boolean): void {
    const wantKind = poly ? SEG_POLY_SAMPLE : SEG_SHARED_SAMPLE;
    if (this.currentSeg?.kind === wantKind) return;
    this.flushSegment();
    this.startSegment(wantKind, poly);
  }

  beginSampleSegment(poly: boolean, body: () => void): void {
    const prev = this.currentSeg;
    const wasSample = prev?.kind === SEG_POLY_SAMPLE || prev?.kind === SEG_SHARED_SAMPLE;
    const prevPoly = prev?.poly ?? poly;
    this.ensureSampleScope(poly);
    try {
      body();
    } finally {
      if (wasSample) this.ensureSampleScope(prevPoly);
      else this.flushSegment();
    }
  }

  beginTick16Segment(poly: boolean, guards: Expr[], body: () => void): void {
    const prev = this.currentSeg;
    const wasSample = prev?.kind === SEG_POLY_SAMPLE || prev?.kind === SEG_SHARED_SAMPLE;
    const prevPoly = prev?.poly ?? poly;
    this.flushSegment();
    this.startSegment(poly ? SEG_POLY_TICK16 : SEG_SHARED_TICK16, poly, guards);
    try {
      body();
    } finally {
      this.flushSegment();
      if (wasSample) this.ensureSampleScope(prevPoly);
    }
  }

  emitOp(...words: number[]): void {
    this.activeSegment().ops.push(words);
  }

  constExpr(value: number, forcePoly?: boolean): SignalExpr {
    const poly = forcePoly ?? this.activeSegment().poly;
    const cIdx = this.constIndex(value);
    const key = poly ? cIdx * 2 + 1 : cIdx * 2;
    const hit = this.globalConstCache.get(key);
    if (hit) return hit;
    const reg = this.allocReg(poly);
    (poly ? this.constV4 : this.constS1).set(reg, this.consts[cIdx]);
    const expr = this.makeExpr(poly, reg, value);
    this.globalConstCache.set(key, expr);
    return expr;
  }

  coerceArg(arg: DspArg, targetPoly?: boolean): Expr {
    const wantPoly = targetPoly ?? this.currentPoly;
    if (typeof arg === "number") return this.constExpr(arg, wantPoly);
    if (!arg.isParam && arg.constValue !== undefined) {
      return this.constExpr(arg.constValue, wantPoly);
    }
    return wantPoly && !arg.poly ? this.splatToPoly(arg) : arg;
  }

  splatToPoly(shared: Expr): SignalExpr {
    if (shared.poly) return shared as SignalExpr;
    if (!shared.isParam && shared.constValue !== undefined) {
      return this.constExpr(shared.constValue, true);
    }
    const seg = this.activeSegment();
    if (!seg.poly) throw new Error("Cannot splat to V4 inside a shared S1 segment.");
    const cached = seg.splatCache.get(shared.reg);
    if (cached) return cached;
    const dst = this.allocReg(true);
    this.emitOp(OP_SPLAT_S1_TO_V4, shared.reg, dst);
    const out = this.makeExpr(true, dst);
    seg.splatCache.set(shared.reg, out);
    return out;
  }

  emitLazyGtS1(lhsS1: Expr, rhsS1: Expr, ifTrue: () => DspArg, ifFalse: () => DspArg): SignalExpr {
    const seg = this.activeSegment();
    const { poly } = seg;
    const dst = this.allocReg(poly);
    // Splats made inside one arm do not exist on the other path.
    const splats = seg.splatCache;
    const arm = (value: () => DspArg) => {
      seg.splatCache = new Map(splats);
      const src = this.coerceArg(value(), poly).reg;
      this.emitOp((poly ? V4_UNARY_BASE : S1_UNARY_BASE) + UNARY_MOVE, src, dst);
      if (this.currentSeg !== seg) throw new Error("A lazy branch cannot change DSP segment.");
    };
    this.emitOp(OP_IF_GT_S1, lhsS1.reg, rhsS1.reg);
    arm(ifTrue);
    this.emitOp(OP_ELSE);
    arm(ifFalse);
    this.emitOp(OP_END);
    seg.splatCache = splats;
    return this.makeExpr(poly, dst);
  }

  private emitAlignedMath(s1Base: number, v4Base: number, off: number, args: Expr[]): SignalExpr {
    const poly = this.currentPoly || args.some((e) => e.poly);
    const regs = args.map((e) => (poly && !e.poly ? this.splatToPoly(e).reg : e.reg));
    const dst = this.allocReg(poly);
    this.emitOp((poly ? v4Base : s1Base) + off, ...regs, dst);
    return this.makeExpr(poly, dst);
  }

  emitUnary(off: number, src: Expr): SignalExpr {
    return this.emitAlignedMath(S1_UNARY_BASE, V4_UNARY_BASE, off, [src]);
  }
  emitBinary(off: number, lhs: Expr, rhs: Expr): SignalExpr {
    return this.emitAlignedMath(S1_BINARY_BASE, V4_BINARY_BASE, off, [lhs, rhs]);
  }
  emitTernary(off: number, a: Expr, b: Expr, c: Expr): SignalExpr {
    return this.emitAlignedMath(S1_TERNARY_BASE, V4_TERNARY_BASE, off, [a, b, c]);
  }
  emitSelect(off: number, lhs: Expr, rhs: Expr, t: Expr, f: Expr): SignalExpr {
    return this.emitAlignedMath(S1_SELECT_BASE, V4_SELECT_BASE, off, [lhs, rhs, t, f]);
  }
  emitVoiceIndex(): SignalExpr {
    const dst = this.allocReg(true);
    this.emitOp(OP_VOICE_INDEX_V4, dst);
    return this.makeExpr(true, dst);
  }
  emitWriteLane(dstPolyReg: number, lane: number, srcShared: Expr): void {
    this.emitOp(OP_WRITE_LANE_FROM_S1, srcShared.reg, lane, dstPolyReg);
  }

  emitReduceVoices(polyExpr: Expr, method = REDUCE_SUM): SignalExpr {
    if (!polyExpr.poly) return polyExpr as SignalExpr;
    const dst = this.allocReg(false);
    this.beginSampleSegment(false, () =>
      this.emitOp(OP_REDUCE_V4_TO_S1, polyExpr.reg, method, dst)
    );
    return this.makeExpr(false, dst);
  }
  emitExtractLane(polyExpr: Expr, lane: number): SignalExpr {
    if (!polyExpr.poly) return polyExpr as SignalExpr;
    const dst = this.allocReg(false);
    this.beginSampleSegment(false, () =>
      this.emitOp(OP_EXTRACT_LANE_TO_S1, polyExpr.reg, lane, dst)
    );
    return this.makeExpr(
      false,
      dst,
      undefined,
      polyExpr.isParam
        ? undefined
        : { packetSlot: polyExpr.packetSlot, selectedSlot: polyExpr.selectedSlot }
    );
  }
  allocStateBuffer(
    nodeId: string,
    tag: string,
    poly: boolean,
    perLaneLen: number,
    initial?: ArrayLike<number>
  ): StateBuffer {
    return createStateBuffer(
      this,
      this.states,
      this.consts,
      nodeId,
      tag,
      poly,
      perLaneLen,
      initial
    );
  }

  allocStateVar(
    nodeId: string,
    tag: string,
    poly: boolean,
    initial: number | ArrayLike<number> = 0,
    bindProp: string | null = tag
  ): StateVar {
    return createStateVar(this, nodeId, tag, poly, initial, bindProp);
  }

  bindStateProperty(
    nodeId: string,
    prop: string,
    { slot, poly, perLaneLen }: { slot: number; poly: boolean; perLaneLen: number },
    view: StateView = ["scalar"]
  ): void {
    this.stateBindings.push({ nodeId, prop, slot, poly, perLaneLen, view });
  }

  getTransportSlot(): number {
    if (this.sharedTransportSlot < 0) {
      this.sharedTransportSlot = this.allocStateBuffer("__transport", "clock", false, 10).slot;
    }
    return this.sharedTransportSlot;
  }

  allocConvolver(nodeId: string, tag: string, poly: boolean): number {
    const baseIdx = this.convolverKeys.length;
    const count = poly ? Math.ceil(this.activeLanes / 4) * 4 : 1;
    for (let i = 0; i < count; i++) {
      this.convolverKeys.push(fnv1a64(`${this.partTag}:${nodeId}:${tag}:conv:${i}`));
    }
    return baseIdx;
  }

  registerModDepth(depth: number): number {
    const modIdx = this.modDepthConsts.length;
    this.modDepthConsts.push(this.constIndex(depth));
    return modIdx;
  }

  defineParameter(
    destKey: string | null,
    spec: Parameter,
    baseNorm: number,
    routes: ModRouteInput[] = []
  ): ParamExpr {
    const { paramEntry, compiledRoutes, isPoly, outReg } = encodeParameterEntry(
      spec,
      baseNorm,
      routes,
      this.sr,
      (p) => this.allocReg(p),
      (v) => this.constIndex(v)
    );
    const paramSlot = this.params.length;
    this.params.push(paramEntry);
    if (destKey) this.paramSlots.set(destKey, paramSlot);
    if (compiledRoutes.length > 0)
      this.modGroups.push({ paramIdx: paramSlot, routes: compiledRoutes });
    return { kind: "expr", isParam: true, poly: isPoly, reg: outReg, paramSlot, spec } as ParamExpr;
  }

  defineBypassControl(nodeId: string, initialBypass: boolean): ParamExpr {
    const p = this.defineParameter(null, UNIT_SPEC, initialBypass ? 1 : 0);
    this.bypassSlots.set(nodeId, p.paramSlot);
    return p;
  }

  defineAnalogControls(nodeId: string, rawAnalog: unknown, isFilter: boolean): LiveAnalogExprs {
    const { exprs, slots } = buildAnalogControlGroup(
      (spec, base) => this.defineParameter(null, spec, base),
      rawAnalog,
      isFilter
    );
    this.analogSlots.set(nodeId, slots);
    return exprs;
  }

  finish(
    outLReg: number,
    outRReg: number,
    polySinkLReg = -1,
    polySinkRReg = -1
  ): CompiledProgramTape {
    this.flushSegment();
    return serializeProgramTape(this, outLReg, outRReg, polySinkLReg, polySinkRReg);
  }
}
