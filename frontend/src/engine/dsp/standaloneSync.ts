import type { DspKernelHandle } from "../../audio/wasmInstance";
import type { KernelContext } from "../model";
import { num, readPacketOutput, syncPacketInput } from "./standalonePackets";
import type { CompiledProgramTape, SignalRegMeta } from "./types";

export type SinkMode = 0 | 1 | 2;

export interface StandaloneFamily {
  size?: number;
  inputs?: Map<string, string>;
  outputs?: Record<string, string>;
  poly?: Set<string> & { single?: Set<string> };
  stacks?: Array<{
    signals: Record<string, { v?: number; l?: number; r?: number }>;
    left?: number;
    right?: number;
    started?: number;
    performance?: {
      bus?: {
        Gate?: { v?: number };
        Pitch?: { v?: number };
        Velocity?: { v?: number };
      };
    };
  }>;
  transport?: Record<string, unknown>;
  speaker?: boolean;
  pair?: { l: number; r: number; stereo: boolean };
}

export interface StandaloneInputBind {
  name: string;
  domain: string;
  poly: boolean;
  stereo: boolean;
  fallback: number;
  regL: number;
  regR: number;
  attackReg: number;
  periodReg: number;
  packetSlot: number;
  polySrcKey?: string;
}

export interface StandaloneOutputBind {
  name: string;
  domain: string;
  stereo: boolean;
  regV: number;
  regL: number;
  regR: number;
  attackReg: number;
  periodReg: number;
  packetSlot: number;
  selectedSlot: number;
}

let sampleLockResolver: ((lock: unknown) => number) | null = null;

export function registerSampleLockSlabResolver(fn: (lock: unknown) => number): void {
  sampleLockResolver = fn;
}

export function resolveSampleLockPlus1(lock: unknown): number {
  return lock != null && sampleLockResolver ? sampleLockResolver(lock) : 0;
}

function writeV4Lane(
  v4: Float64Array,
  numV4: number,
  reg: number,
  lane: number,
  val: number
): void {
  const offset = ((lane >> 2) * numV4 + reg) * 4 + (lane & 3);
  if (offset < v4.length) v4[offset] = val;
}

function syncSingleInstHostReg(
  put: (k: string, v: number) => void,
  i: number,
  pair: { l?: number; r?: number; stereo?: boolean } | undefined,
  silentFlag: unknown
): void {
  put(`host.instSilent${i}`, silentFlag ? 1 : 0);
  if (i === 0) return;
  put(`host.instL${i}`, num(pair?.l));
  put(`host.instR${i}`, num(pair?.r));
  put(`host.instStereo${i}`, pair?.stereo ? 1 : 0);
}

function syncArrayHostRegs(
  put: (k: string, v: number) => void,
  host: Record<string, unknown>
): void {
  const inst = (host.inst as Array<{ l?: number; r?: number; stereo?: boolean } | undefined>) ?? [];
  const instSilent = (host.instSilent as ArrayLike<unknown>) ?? [];
  for (let i = 0; i < 4; i++) syncSingleInstHostReg(put, i, inst[i], instSilent[i]);
  put("host.sampleLockPlus1", resolveSampleLockPlus1(host.sampleLock));
  const dr = host.dr as number[] | undefined;
  if (!dr) return;
  put("host.dr0", num(dr[0], 9));
  put("host.dr1", num(dr[1], 9));
  put("host.dr2", num(dr[2], 9));
}

function syncHostRegisters(
  s1: Float64Array,
  tape: CompiledProgramTape,
  host: Record<string, unknown>
): void {
  const put = (k: string, v: number) => {
    const info = tape.signalRegs.get(k);
    if (info && !info.poly) s1[info.reg] = v;
  };
  const gObj = host.g as { bpm?: number } | undefined;
  put("host.bpm", gObj ? num(gObj.bpm, 120) : 120);
  put("host.phase", num(host.phase));
  put("host.delta", num(host.delta));
  put("host.edit", host.edit ? 1 : 0);
  put("host.familyClock", num(host.familyClock));
  put("host.note", num(host.note, 48));
  put("host.gate", num(host.gate));
  put("host.vel", num(host.vel));
  put("host.kitL", num(host.kitL));
  put("host.kitR", num(host.kitR));
  const busIn = num(host.busIn);
  put("host.busL", num(host.busL, busIn));
  put("host.busR", num(host.busR, busIn));
  put("host.side", num(host.side));
  put("host.modIn", num(host.modIn));
  put("host.fxL", num(host.fxL));
  put("host.fxR", num(host.fxR));
  put("host.slot", num(host.slot));
  put("host.copy", num(host.copy));
  syncArrayHostRegs(put, host);
}

const fallbackTransportTurns = new WeakMap<
  DspKernelHandle,
  { turn: number; loop: number; phase: number }
>();

function syncTransportSlot(
  kernel: DspKernelHandle,
  tv: Float64Array,
  host: Record<string, unknown>,
  tr: Record<string, unknown> | undefined,
  sr: number
): void {
  if (tr) {
    const time = num(tr.time);
    tv[0] = tr.running ? 1 : 0;
    tv[1] = time;
    tv[2] = num(tr.straight, time);
    tv[3] = num(tr.bar, 16);
    tv[4] = num(tr.beat, 4);
    tv[5] = num(tr.unit, (sr * 15) / 120);
    tv[6] = num(tr.epoch);
    tv[7] = num(tr.loop);
    tv[8] = num(tr.turn);
    tv[9] = num(tr.phase);
    return;
  }
  let st = fallbackTransportTurns.get(kernel);
  if (!st) {
    st = { turn: 0, loop: 0, phase: 0 };
    fallbackTransportTurns.set(kernel, st);
  }
  const ph = num(host.phase);
  if (ph < st.phase) st.loop = ++st.turn;
  st.phase = ph;
  const bar = num(host.length, 16);
  const gObj = host.g as { bpm?: number; meter?: number[] } | undefined;
  const bpm = gObj ? num(gObj.bpm, 120) : 120;
  const beat = 16 / num(gObj?.meter?.[1], 4);
  const time = (ph + st.turn) * bar;
  tv[0] = host.running ? 1 : 0;
  tv[1] = time;
  tv[2] = time;
  tv[3] = bar;
  tv[4] = beat;
  tv[5] = (sr * 15) / bpm;
  tv[6] = 0;
  tv[7] = st.loop;
  tv[8] = st.turn;
  tv[9] = ph;
}

export function syncHostAndTransport(
  kernel: DspKernelHandle,
  tape: CompiledProgramTape,
  host: Record<string, unknown>,
  family: StandaloneFamily | undefined,
  sr: number,
  hasHostRegs = true
): void {
  if (hasHostRegs) syncHostRegisters(kernel.regsS1View(), tape, host);
  if (tape.transportSlot >= 0) {
    syncTransportSlot(
      kernel,
      kernel.stateSlotView(tape.transportSlot),
      host,
      family?.transport,
      sr
    );
  }
}

function syncPolyStackInput(
  v4: Float64Array,
  numV4: number,
  ib: StandaloneInputBind,
  stacks: NonNullable<StandaloneFamily["stacks"]>,
  activeLanes: number
): void {
  const key = ib.polySrcKey!;
  for (let lane = 0; lane < activeLanes; lane++) {
    const sigCell = stacks[lane]?.signals[key];
    const lVal = ib.stereo ? num(sigCell?.l) : num(sigCell?.v);
    writeV4Lane(v4, numV4, ib.regL, lane, lVal);
    if (ib.stereo) writeV4Lane(v4, numV4, ib.regR, lane, num(sigCell?.r));
  }
}

function syncSharedCellInput(
  kernel: DspKernelHandle,
  s1: Float64Array,
  ib: StandaloneInputBind,
  cell: Record<string, unknown>,
  hostAttack: boolean,
  noteGateRef: unknown
): void {
  const baseV = num(cell.v, ib.fallback);
  if (ib.stereo) {
    s1[ib.regL] = num(cell.l, baseV);
    s1[ib.regR] = num(cell.r, baseV);
  } else {
    s1[ib.regL] = baseV;
    const isNoteGate = ib.name === "Gate" && Boolean(noteGateRef && cell === noteGateRef);
    s1[ib.attackReg] = Boolean(cell.attack) || (isNoteGate && hostAttack) ? 1 : 0;
    s1[ib.periodReg] = num(cell.period);
  }
  if (ib.packetSlot >= 0) syncPacketInput(kernel, ib.packetSlot, ib.domain, cell);
}

type StackEntry = NonNullable<StandaloneFamily["stacks"]>[number];

function writeOptionalPolyReg(
  v4: Float64Array,
  numV4: number,
  info: SignalRegMeta | undefined,
  lane: number,
  val: number
): void {
  if (info?.poly) writeV4Lane(v4, numV4, info.reg, lane, val);
}

function readStackNoteBus(
  st: StackEntry | undefined,
  sigKey: string,
  busCell: { v?: number } | undefined,
  fallback: number
): number {
  return num(st?.signals[sigKey]?.v ?? busCell?.v, fallback);
}

function syncSingleLaneVoiceRegs(
  v4: Float64Array,
  tape: CompiledProgramTape,
  st: StackEntry | undefined,
  lane: number
): void {
  const regs = tape.signalRegs;
  const nv4 = tape.numV4;
  const bus = st?.performance?.bus;
  writeOptionalPolyReg(v4, nv4, regs.get("note.__left"), lane, num(st?.left, 1));
  writeOptionalPolyReg(v4, nv4, regs.get("note.__right"), lane, num(st?.right, 1));
  writeOptionalPolyReg(
    v4,
    nv4,
    regs.get("note.Gate"),
    lane,
    readStackNoteBus(st, "note.Gate", bus?.Gate, 0)
  );
  writeOptionalPolyReg(
    v4,
    nv4,
    regs.get("note.Pitch"),
    lane,
    readStackNoteBus(st, "note.Pitch", bus?.Pitch, 60)
  );
  writeOptionalPolyReg(
    v4,
    nv4,
    regs.get("note.Velocity"),
    lane,
    readStackNoteBus(st, "note.Velocity", bus?.Velocity, 1)
  );
  writeOptionalPolyReg(v4, nv4, regs.get("note.__started"), lane, num(st?.started));
}

function syncUnisonWeights(
  v4: Float64Array,
  tape: CompiledProgramTape,
  stacks: StandaloneFamily["stacks"],
  activeLanes: number
): void {
  const list = stacks ?? [];
  for (let lane = 0; lane < activeLanes; lane++) {
    syncSingleLaneVoiceRegs(v4, tape, list[lane], lane);
  }
}

const EMPTY_OBJ: Record<string, unknown> = {};

function extractHostGateMeta(rawHost: unknown): { hostAttack: boolean; noteGateRef: unknown } {
  if (!rawHost) return { hostAttack: false, noteGateRef: undefined };
  const host = rawHost as Record<string, unknown>;
  const hostSigs = host.signals as Record<string, unknown> | undefined;
  return {
    hostAttack: Boolean(host.attack),
    noteGateRef: hostSigs ? hostSigs["note.Gate"] : undefined,
  };
}

export function syncStandaloneInputs(
  kernel: DspKernelHandle,
  tape: CompiledProgramTape,
  rawCtx: KernelContext,
  inputBinds: readonly StandaloneInputBind[],
  family: StandaloneFamily | undefined,
  activeLanes: number,
  hasNotePolyRegs = true
): void {
  const s1 = kernel.regsS1View();
  const stacks = family?.stacks;
  if (hasNotePolyRegs) syncUnisonWeights(kernel.regsV4View(), tape, stacks, activeLanes);
  const { hostAttack, noteGateRef } = extractHostGateMeta(rawCtx.host);
  const rMap = (rawCtx.r ?? EMPTY_OBJ) as Record<string, Record<string, unknown> | undefined>;

  for (let i = 0; i < inputBinds.length; i++) {
    const ib = inputBinds[i];
    if (ib.poly && ib.polySrcKey && stacks) {
      syncPolyStackInput(kernel.regsV4View(), tape.numV4, ib, stacks, activeLanes);
    } else {
      syncSharedCellInput(kernel, s1, ib, rMap[ib.name] ?? EMPTY_OBJ, hostAttack, noteGateRef);
    }
  }
}

function writeSingleOutputBind(
  kernel: DspKernelHandle,
  s1After: Float64Array,
  ob: StandaloneOutputBind,
  outCell: Record<string, unknown>
): void {
  outCell.v = s1After[ob.regV];
  if (ob.stereo) {
    outCell.l = s1After[ob.regL];
    outCell.r = s1After[ob.regR];
  }
  if (ob.attackReg >= 0) outCell.attack = s1After[ob.attackReg] > 0.5;
  if (ob.periodReg >= 0) outCell.period = s1After[ob.periodReg];
  if (ob.selectedSlot >= 0) outCell.selected = kernel.stateSlotView(ob.selectedSlot)[0];
  if (ob.packetSlot >= 0) readPacketOutput(kernel, ob.packetSlot, ob.domain, outCell);
}

function writeStandaloneSink(
  kernel: DspKernelHandle,
  sink: NonNullable<KernelContext["sink"]>,
  sinkMode: SinkMode,
  instoutFamily?: StandaloneFamily,
  instoutStereo = false
): void {
  if (sinkMode === 0) return;
  const l = kernel.outLF64View(1)[0];
  const r = kernel.outRF64View(1)[0];
  if (sinkMode === 1) {
    sink.l = num(sink.l) + l;
    sink.r = num(sink.r) + r;
  } else {
    sink.l = l;
    sink.r = r;
  }
  if (instoutFamily) instoutFamily.pair = { l, r, stereo: instoutStereo };
}

export function writeBackOutputs(
  kernel: DspKernelHandle,
  rawCtx: KernelContext,
  outBinds: readonly StandaloneOutputBind[],
  sinkMode: SinkMode = 0,
  instoutFamily?: StandaloneFamily,
  instoutStereo = false
): void {
  const s1After = kernel.regsS1View();
  const outMap = rawCtx.o as Record<string, Record<string, unknown> | undefined> | undefined;
  if (outMap) {
    for (const ob of outBinds) {
      const outCell = outMap[ob.name];
      if (outCell) writeSingleOutputBind(kernel, s1After, ob, outCell);
    }
  }
  if (rawCtx.sink) writeStandaloneSink(kernel, rawCtx.sink, sinkMode, instoutFamily, instoutStereo);
}
