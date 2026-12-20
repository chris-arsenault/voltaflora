import type { BlockTask } from "./blockTasks";
import { emitProgram } from "./emit/emitProgram";
import { PROGRAM_MAGIC, SOLVER_OPCODE_BASE } from "../../audio/wasmAbi";
import {
  memoryRegisters,
  type ProgramCode,
  type RegisterSets,
  type SegmentCode,
} from "./emit/registers";
import {
  type CompiledModRoute,
  PARAM_FLAG_POLY,
  ROUTE_FLAG_SIDE_POLY,
  ROUTE_FLAG_SOURCE_POLY,
} from "./paramEncoding";
import type {
  AnalogSlotGroup,
  CompiledProgramTape,
  NetworkStateBinding,
  SignalRegMeta,
  StatePropertyBinding,
} from "./types";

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

export interface SegmentRecord extends SegmentCode {
  guardS1: number[];
  guardV4: number[];
  ops: number[][];
}

export interface ProgramSerializeInput {
  constIndex(value: number): number;
  consts: number[];
  activeLanes: number;
  numV4: number;
  numS1: number;
  states: StateEntry[];
  params: ParamEntry[];
  modDepthConsts: number[];
  modGroups: Array<{ paramIdx: number; routes: CompiledModRoute[] }>;
  segments: SegmentRecord[];
  constS1: Map<number, number>;
  constV4: Map<number, number>;
  convolverKeys: Array<[number, number]>;
  paramSlots: Map<string, number>;
  bypassSlots: Map<string, number>;
  analogSlots: Map<string, AnalogSlotGroup>;
  liveTables: Map<string, number>;
  signalRegs: Map<string, SignalRegMeta>;
  stateBindings: StatePropertyBinding[];
  networkBindings: NetworkStateBinding[];
  meterSlots: Map<string, { slot: number; offset: number }>;
  blockTasks: BlockTask[];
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

/** The kernel only needs each segment's guards and solver calls; the rest is emitted as WASM. */
function appendSegments(words: number[], segments: SegmentRecord[]): void {
  words.push(segments.length);
  for (const seg of segments) {
    words.push(seg.kind, seg.guardS1.length, ...seg.guardS1, seg.guardV4.length, ...seg.guardV4);
    const solvers = seg.ops.filter((op) => op[0] >= SOLVER_OPCODE_BASE);
    words.push(solvers.length, ...solvers.flat());
  }
}

/** Constants are inlined in emitted code; only those visible in memory are uploaded. */
function appendConstRegisters(
  words: number[],
  code: ProgramCode,
  constIndex: (value: number) => number
): void {
  const { memory } = code;
  const entries: number[][] = [];
  for (const [reg, v] of code.constS1)
    if (memory.s1.has(reg)) entries.push([0, reg, constIndex(v)]);
  for (const [reg, v] of code.constV4)
    if (memory.v4.has(reg)) entries.push([1, reg, constIndex(v)]);
  words.push(entries.length, ...entries.flat());
}

function appendConvolvers(words: number[], convolverKeys: Array<[number, number]>): void {
  if (convolverKeys.length === 0) return;
  words.push(convolverKeys.length);
  for (const [lo, hi] of convolverKeys) words.push(lo, hi);
}

/** Registers read or written by parameters, modulation, guards, outputs or the host. */
function hostRegisters(
  inp: ProgramSerializeInput,
  outputs: number[],
  polySinks: number[]
): RegisterSets {
  const s1 = new Set(outputs);
  const v4 = new Set(polySinks);
  const add = (poly: boolean, reg: number | undefined) => {
    if (reg !== undefined) (poly ? v4 : s1).add(reg);
  };
  for (const p of inp.params) add((p.flags & PARAM_FLAG_POLY) !== 0, p.outReg);
  for (const { routes } of inp.modGroups) {
    for (const r of routes) {
      add((r.flags & ROUTE_FLAG_SOURCE_POLY) !== 0, r.srcReg);
      add((r.flags & ROUTE_FLAG_SIDE_POLY) !== 0, r.sideReg);
    }
  }
  for (const seg of inp.segments) {
    for (const reg of seg.guardS1) add(false, reg);
    for (const reg of seg.guardV4) add(true, reg);
  }
  for (const { poly, reg, regR, regMono } of inp.signalRegs.values()) {
    for (const r of [reg, regR, regMono]) add(poly, r);
  }
  return { s1, v4 };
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
  appendSegments(words, inp.segments);
  const code: ProgramCode = {
    activeLanes: inp.activeLanes,
    numV4: inp.numV4,
    segments: inp.segments,
    states: inp.states,
    constS1: inp.constS1,
    constV4: inp.constV4,
    memory: memoryRegisters(
      inp.segments,
      hostRegisters(inp, [outLReg, outRReg], [polySinkLReg, polySinkRReg])
    ),
  };
  appendConstRegisters(words, code, (v) => inp.constIndex(v));
  appendConvolvers(words, inp.convolverKeys);

  return {
    wasm: emitProgram(code),
    stateCount: inp.states.length,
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
    blockTasks: inp.blockTasks,
    transportSlot: inp.sharedTransportSlot,
    outLReg,
    outRReg,
    polySinkLReg,
    polySinkRReg,
  };
}
