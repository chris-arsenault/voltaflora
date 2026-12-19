import {
  OP_JUMP,
  OP_JUMP_IF_LE_S1,
  PROGRAM_MAGIC,
  S1_UNARY_BASE,
  UNARY_MOVE,
  V4_UNARY_BASE,
} from "../../audio/wasmAbi";
import type { CompiledModRoute } from "./paramEncoding";
import type {
  AnalogSlotGroup,
  BlockHook,
  CompiledProgramTape,
  DspArg,
  Expr,
  NetworkStateBinding,
  SignalExpr,
  SignalRegMeta,
  StatePropertyBinding,
} from "./types";

export interface LazySegmentHost {
  poly: boolean;
  opCount: number;
  words: number[];
  splatCache: Map<number, SignalExpr>;
}

export function emitLazyBranchOnSegment(
  seg: LazySegmentHost,
  allocReg: (poly: boolean) => number,
  emitOp: (...words: number[]) => void,
  coerceArg: (arg: DspArg, poly: boolean) => Expr,
  makeExpr: (poly: boolean, reg: number) => SignalExpr,
  lhsS1: Expr,
  rhsS1: Expr,
  ifTrue: () => DspArg,
  ifFalse: () => DspArg
): SignalExpr {
  const poly = seg.poly;
  const dst = allocReg(poly);
  const moveCode = (poly ? V4_UNARY_BASE : S1_UNARY_BASE) + UNARY_MOVE;
  const savedSplats = new Map(seg.splatCache);
  const j1Op = seg.opCount;
  const j1Word = seg.words.length + 3;
  emitOp(OP_JUMP_IF_LE_S1, lhsS1.reg, rhsS1.reg, 0);
  emitOp(moveCode, coerceArg(ifTrue(), poly).reg, dst);
  const j2Op = seg.opCount;
  const j2Word = seg.words.length + 1;
  emitOp(OP_JUMP, 0);
  seg.words[j1Word] = seg.opCount - (j1Op + 1);
  seg.splatCache = new Map(savedSplats);
  emitOp(moveCode, coerceArg(ifFalse(), poly).reg, dst);
  seg.words[j2Word] = seg.opCount - (j2Op + 1);
  seg.splatCache = savedSplats;
  return makeExpr(poly, dst);
}

export interface StateEntry {
  keyLo: number;
  keyHi: number;
  isPoly: boolean;
  stride: number;
  initOff: number;
  initLen: number;
}

export interface ParamEntry {
  flags: number;
  minConst: number;
  maxConst: number;
  baseConst: number;
  outReg: number;
}

export interface SegmentRecord {
  kind: number;
  guardS1: number[];
  guardV4: number[];
  opCount: number;
  words: number[];
}

export interface ProgramSerializeInput {
  consts: number[];
  activeLanes: number;
  numV4: number;
  numS1: number;
  states: StateEntry[];
  params: ParamEntry[];
  modDepthConsts: number[];
  modGroups: Array<{ paramIdx: number; routes: CompiledModRoute[] }>;
  segments: SegmentRecord[];
  convolverKeys: Array<[number, number]>;
  paramSlots: Map<string, number>;
  bypassSlots: Map<string, number>;
  analogSlots: Map<string, AnalogSlotGroup>;
  liveTables: Map<string, number>;
  signalRegs: Map<string, SignalRegMeta>;
  stateBindings: StatePropertyBinding[];
  networkBindings: NetworkStateBinding[];
  meterSlots: Map<string, { slot: number; offset: number }>;
  blockHooks: BlockHook[];
  sharedTransportSlot: number;
}

function appendModGroups(
  words: number[],
  groups: Array<{ paramIdx: number; routes: CompiledModRoute[] }>
): void {
  words.push(groups.length);
  for (const grp of groups) {
    words.push(grp.paramIdx, grp.routes.length);
    for (const r of grp.routes) {
      words.push(
        r.modIdx,
        r.flags,
        r.srcReg,
        r.sideReg,
        r.curveConst,
        r.alphaConst,
        r.paramAConst,
        r.paramBConst
      );
    }
  }
}

function appendSegmentsAndConvolvers(
  words: number[],
  segments: SegmentRecord[],
  convolverKeys: Array<[number, number]>
): void {
  words.push(segments.length);
  for (const seg of segments) {
    words.push(seg.kind, seg.guardS1.length, ...seg.guardS1, seg.guardV4.length, ...seg.guardV4);
    words.push(seg.opCount, ...seg.words);
  }
  if (convolverKeys.length > 0) {
    words.push(convolverKeys.length);
    for (const [lo, hi] of convolverKeys) words.push(lo, hi);
  }
}

export function serializeProgramTape(
  inp: ProgramSerializeInput,
  outLReg: number,
  outRReg: number,
  polySinkLReg = -1,
  polySinkRReg = -1
): CompiledProgramTape {
  const words: number[] = [
    PROGRAM_MAGIC,
    inp.params.length,
    inp.modDepthConsts.length,
    inp.numV4,
    inp.numS1,
    inp.activeLanes,
    outLReg < 0 ? 0xffffffff : outLReg,
    outRReg < 0 ? 0xffffffff : outRReg,
    inp.states.length,
  ];
  for (const st of inp.states) {
    words.push(st.keyLo, st.keyHi, st.isPoly ? 1 : 0, st.stride, st.initOff, st.initLen);
  }
  for (const pm of inp.params) {
    words.push(pm.flags, pm.minConst, pm.maxConst, pm.baseConst, pm.outReg);
  }
  for (const dc of inp.modDepthConsts) words.push(dc);
  appendModGroups(words, inp.modGroups);
  appendSegmentsAndConvolvers(words, inp.segments, inp.convolverKeys);

  return {
    words: new Uint32Array(words),
    consts: new Float64Array(inp.consts),
    activeLanes: inp.activeLanes,
    numParams: inp.params.length,
    numMods: inp.modDepthConsts.length,
    numV4: inp.numV4,
    numS1: inp.numS1,
    paramSlots: inp.paramSlots,
    bypassSlots: inp.bypassSlots,
    analogSlots: inp.analogSlots,
    liveTables: inp.liveTables,
    signalRegs: inp.signalRegs,
    stateBindings: inp.stateBindings,
    networkBindings: inp.networkBindings,
    meterSlots: inp.meterSlots,
    blockHooks: inp.blockHooks,
    transportSlot: inp.sharedTransportSlot,
    outLReg,
    outRReg,
    polySinkLReg,
    polySinkRReg,
  };
}
