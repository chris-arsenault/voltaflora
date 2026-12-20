import type { ProgramCode } from "./emit/registers";
import type { DspKernelHandle } from "../../audio/wasmInstance";
import type { ModuleNode, Parameter } from "../model";
import type { ProgramBuilder } from "./program";

declare const PARAM_OPAQUE_BRAND: unique symbol;

/**
 * Symbolic live parameter handle exposed to module `trace()` definitions.
 * Intentionally omits any `.value` getter so TypeScript statically prevents
 * baking live knob positions as trace-time numbers or branching with JS `if`.
 */
export interface ParamExpr {
  readonly [PARAM_OPAQUE_BRAND]: true;
  readonly kind: "expr";
  readonly isParam: true;
  readonly poly: boolean;
  readonly reg: number;
  readonly paramSlot: number;
  readonly spec: Parameter;
  readonly attack?: Expr;
  readonly period?: Expr;
  readonly packetSlot?: number;
  readonly selectedSlot?: number;
}

export interface SignalExpr {
  readonly kind: "expr";
  readonly isParam?: false;
  readonly poly: boolean;
  readonly reg: number;
  readonly constValue?: number;
  readonly attack?: Expr;
  readonly period?: Expr;
  readonly packetSlot?: number;
  readonly selectedSlot?: number;
}

export type Expr = SignalExpr | ParamExpr;
export type DspArg = Expr | number;

export interface StereoExpr {
  readonly kind: "stereo";
  readonly poly: boolean;
  readonly l: Expr;
  readonly r: Expr;
  readonly mono: Expr;
  readonly explicitStereo?: boolean;
}

export type PortExpr = Expr | StereoExpr;

export interface StateVar {
  readonly slot: number;
  readonly offset: number;
  readonly poly: boolean;
  readonly perLaneLen: number;
  read(): SignalExpr;
  write(next: DspArg): void;
  noise(): SignalExpr;
}

export interface StateBuffer {
  readonly slot: number;
  readonly poly: boolean;
  readonly perLaneLen: number;
  readScalar(offset: number): SignalExpr;
  writeScalar(offset: number, next: DspArg): void;
  readAt(idx: DspArg, baseOffset?: number, maxLen?: number): SignalExpr;
  writeAtShared(idx: DspArg, value: DspArg, baseOffset?: number, maxLen?: number): void;
}

export interface StatePropertyAccessor {
  get(laneSlice: Float64Array, kernel: DspKernelHandle): unknown;
  set?(laneSlice: Float64Array, value: unknown): void;
}

export interface StatePropertyBinding {
  readonly nodeId: string;
  readonly prop: string;
  readonly slot: number;
  readonly poly: boolean;
  readonly perLaneLen: number;
  readonly accessor: StatePropertyAccessor;
}

export interface NetworkStateBinding {
  readonly nodeId: string;
  readonly slot: number;
  readonly poly: boolean;
  readonly perLaneLen: number;
}

export interface BlockHookContext {
  readonly kernel: DspKernelHandle;
  readonly sr: number;
  readonly frames: number;
}

export type BlockHook = (ctx: BlockHookContext) => void;

export interface LiveAnalogExprs {
  readonly on: ParamExpr;
  readonly tol: ParamExpr;
  readonly drift: ParamExpr;
  readonly warmth: ParamExpr;
  readonly circuit: ParamExpr; // 0=OTA, 1=Ladder, 2=MS20, 3=SEM
  readonly track: ParamExpr;
}

export type DspTemplateTag = (strings: TemplateStringsArray, ...args: DspArg[]) => SignalExpr;

export interface AnalogSlotGroup {
  on: number;
  tol: number;
  drift: number;
  warmth: number;
  circuit: number;
  track: number;
}

export interface SignalRegMeta {
  poly: boolean;
  reg: number;
  regR?: number;
  regMono?: number;
  packetSlot?: number;
  selectedSlot?: number;
}

export interface CompiledProgramTape {
  /** Traced ops the emitter turns into this program's WebAssembly. */
  readonly code: ProgramCode;
  readonly words: Uint32Array;
  readonly consts: Float64Array;
  readonly activeLanes: number;
  readonly numParams: number;
  readonly numMods: number;
  readonly numV4: number;
  readonly numS1: number;
  readonly paramSlots: Map<string, number>;
  readonly bypassSlots: Map<string, number>;
  readonly analogSlots: Map<string, AnalogSlotGroup>;
  readonly liveTables: Map<string, number>;
  readonly signalRegs: Map<string, SignalRegMeta>;
  readonly stateBindings: StatePropertyBinding[];
  readonly networkBindings: NetworkStateBinding[];
  readonly meterSlots: Map<string, { slot: number; offset: number }>;
  readonly blockHooks: BlockHook[];
  readonly transportSlot: number;
  readonly outLReg: number;
  readonly outRReg: number;
  readonly polySinkLReg: number;
  readonly polySinkRReg: number;
}

export interface PortOutputMeta {
  readonly attack?: DspArg;
  readonly period?: DspArg;
  readonly packetSlot?: number;
  readonly selectedSlot?: number;
}

export interface ModuleTraceContext {
  readonly builder: ProgramBuilder;
  readonly n: ModuleNode;
  readonly sr: number;
  readonly poly: boolean;
  readonly activeLanes: number;
  readonly unison: number;
  readonly hasSpeaker: boolean;
  readonly dsp: DspTemplateTag;
  readonly p: Readonly<Record<string, ParamExpr>>;
  readonly r: Readonly<Record<string, PortExpr>>;
  readonly connected: Readonly<Record<string, boolean>>;
  readonly upstreamDomains: Readonly<Record<string, string>>;
  wireSource?(port: string): string | undefined;
  setOutput(port: string, value: DspArg, meta?: PortOutputMeta): void;
  setStereoOutput(
    port: string,
    left: DspArg,
    right: DspArg,
    monoOverride?: DspArg,
    explicitStereo?: boolean
  ): void;
  addSink(left: DspArg, right: DspArg): void;
  setSpeakerSink(left: DspArg, right: DspArg): void;
  state(tag: string, initial?: number | ArrayLike<number>, bindProp?: string | null): StateVar;
  sharedState(
    tag: string,
    initial?: number | ArrayLike<number>,
    bindProp?: string | null
  ): StateVar;
  stateBuffer(
    tag: string,
    perLaneLen: number,
    initial?: ArrayLike<number>,
    forceShared?: boolean
  ): StateBuffer;
  liveTable(tag: string, initial: ArrayLike<number>): StateBuffer;
  bindState(
    prop: string,
    target: { slot: number; poly: boolean; perLaneLen: number },
    accessor?: StatePropertyAccessor
  ): void;
  bindNetwork(buf: StateBuffer): void;
  registerMeter(key: string, expr: DspArg): void;
  onBeforeBlock(hook: BlockHook): void;
  commit(fn: () => void): void;
  analog(isFilter: boolean): LiveAnalogExprs;
  tick16(guards: Expr[], compute: () => void): void;
  voiceIndex(): SignalExpr;
  unisonLeft(): Expr;
  unisonRight(): Expr;
  unisonSeed(): Expr;
  foldPolyInput(port: string): { l: Expr; r: Expr; stereo: boolean };
  inputAttack(port: string): Expr;
  inputPeriod(port: string): Expr;
  inputPacketSlot(port: string, fallbackLen: number): number;
  extShared(key: string): Expr;
  extVoice(key: string): Expr;
  transportSlot(): number;
  allocConvolver(tag?: string, forceShared?: boolean): number;
  reduceVoices(expr: Expr, method?: number): SignalExpr;
}

export type TracedModuleFn = (ctx: ModuleTraceContext) => void;
