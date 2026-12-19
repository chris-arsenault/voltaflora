import type { DspKernelHandle } from "../../audio/wasmInstance";
import type { Engine } from "../engine";
import { readPacketOutput } from "./standalonePackets";
import type { CompiledProgramTape, SignalRegMeta } from "./types";

interface SharedSignalEndEntry {
  readonly cell: Record<string, unknown>;
  readonly domain: string;
  readonly info: SignalRegMeta;
}

interface PolySignalEndEntry {
  readonly cells: Array<Record<string, unknown> | undefined>;
  readonly domain: string;
  readonly info: SignalRegMeta;
}

interface ScalarCell {
  v: number;
}

export interface CompiledEndSyncPlan {
  readonly stacksRef: Engine[];
  readonly firstEffRef: Record<string, number> | undefined;
  readonly lanes: number;
  readonly scalarSharedRegs: Int32Array;
  readonly scalarSharedCells: readonly ScalarCell[];
  readonly shared: readonly SharedSignalEndEntry[];
  readonly scalarPolyV4Indices: Int32Array;
  readonly scalarPolyCells: readonly ScalarCell[];
  readonly poly: readonly PolySignalEndEntry[];
  readonly endPairs: Uint32Array;
  readonly paramSlots: Int32Array;
  readonly paramDests: readonly string[];
  readonly effObjs: Array<Record<string, number>>;
  readonly prevEff: Float64Array;
}

function pushEndRegPairs(dst: number[], kind: 0 | 1, info: SignalRegMeta): void {
  dst.push(kind, info.reg);
  if (info.regR !== undefined) dst.push(kind, info.regR);
  if (info.regMono !== undefined) dst.push(kind, info.regMono);
}

function isOutputSignalKey(key: string, outputs: Record<string, string>): boolean {
  return !key.startsWith("host.") && !key.startsWith("note.") && Object.hasOwn(outputs, key);
}

function isPlainScalarSignal(info: SignalRegMeta): boolean {
  return (
    info.regR === undefined && info.selectedSlot === undefined && info.packetSlot === undefined
  );
}

function syncSharedSignalEnd(
  kernel: DspKernelHandle,
  s1: Float64Array,
  info: SignalRegMeta,
  domain: string,
  cell: Record<string, unknown>
): void {
  if (info.regR !== undefined) {
    const l = s1[info.reg];
    const r = s1[info.regR];
    cell.l = l;
    cell.r = r;
    cell.v = info.regMono !== undefined ? s1[info.regMono] : (l + r) * 0.5;
  } else {
    cell.v = s1[info.reg];
  }
  if (info.selectedSlot !== undefined) cell.selected = kernel.stateSlotView(info.selectedSlot)[0];
  if (info.packetSlot !== undefined) readPacketOutput(kernel, info.packetSlot, domain, cell);
}

function addSharedEndSignal(
  key: string,
  domain: string,
  info: SignalRegMeta,
  stacks: Engine[],
  scalarSharedRegList: number[],
  scalarSharedCells: ScalarCell[],
  shared: SharedSignalEndEntry[],
  pairWords: number[]
): void {
  const cell = stacks[0]?.signals[key] as unknown as Record<string, unknown> | undefined;
  if (!cell) return;
  if (isPlainScalarSignal(info)) {
    scalarSharedRegList.push(info.reg);
    scalarSharedCells.push(cell as unknown as ScalarCell);
  } else {
    shared.push({ cell, domain, info });
  }
  pushEndRegPairs(pairWords, 0, info);
}

function addPolyEndSignal(
  key: string,
  domain: string,
  info: SignalRegMeta,
  numV4: number,
  stacks: Engine[],
  scalarPolyIdxList: number[],
  scalarPolyCells: ScalarCell[],
  poly: PolySignalEndEntry[],
  pairWords: number[]
): void {
  const cells = stacks.map((h) => h.signals[key] as unknown as Record<string, unknown> | undefined);
  if (isPlainScalarSignal(info)) {
    for (let lane = 0; lane < cells.length; lane++) {
      const cell = cells[lane];
      if (!cell) continue;
      const gBase = (lane >> 2) * numV4;
      scalarPolyIdxList.push((gBase + info.reg) * 4 + (lane & 3));
      scalarPolyCells.push(cell as unknown as ScalarCell);
    }
  } else {
    poly.push({ cells, domain, info });
  }
  pushEndRegPairs(pairWords, 1, info);
}

export function buildEndSyncPlan(
  tape: CompiledProgramTape,
  stacks: Engine[],
  outputs: Record<string, string>
): CompiledEndSyncPlan {
  const scalarSharedRegList: number[] = [];
  const scalarSharedCells: ScalarCell[] = [];
  const shared: SharedSignalEndEntry[] = [];
  const scalarPolyIdxList: number[] = [];
  const scalarPolyCells: ScalarCell[] = [];
  const poly: PolySignalEndEntry[] = [];
  const pairWords: number[] = [];

  for (const [key, info] of tape.signalRegs) {
    if (!isOutputSignalKey(key, outputs)) continue;
    const domain = outputs[key];
    if (!info.poly) {
      addSharedEndSignal(
        key,
        domain,
        info,
        stacks,
        scalarSharedRegList,
        scalarSharedCells,
        shared,
        pairWords
      );
    } else {
      addPolyEndSignal(
        key,
        domain,
        info,
        tape.numV4,
        stacks,
        scalarPolyIdxList,
        scalarPolyCells,
        poly,
        pairWords
      );
    }
  }

  const paramSlotList: number[] = [];
  const paramDests: string[] = [];
  for (const [dest, slot] of tape.paramSlots) {
    paramDests.push(dest);
    paramSlotList.push(slot);
  }
  const prevEff = new Float64Array(stacks.length * tape.numParams);
  prevEff.fill(Number.NaN);
  return {
    stacksRef: stacks,
    firstEffRef: stacks[0]?.effective,
    lanes: stacks.length,
    scalarSharedRegs: new Int32Array(scalarSharedRegList),
    scalarSharedCells,
    shared,
    scalarPolyV4Indices: new Int32Array(scalarPolyIdxList),
    scalarPolyCells,
    poly,
    endPairs: new Uint32Array(pairWords),
    paramSlots: new Int32Array(paramSlotList),
    paramDests,
    effObjs: stacks.map((h) => h.effective),
    prevEff,
  };
}

function syncPolyEntryEnd(
  kernel: DspKernelHandle,
  v4: Float64Array,
  nv4: number,
  entry: PolySignalEndEntry
): void {
  const { cells, domain, info } = entry;
  for (let lane = 0; lane < cells.length; lane++) {
    const cell = cells[lane];
    if (!cell) continue;
    const gBase = (lane >> 2) * nv4;
    const sub = lane & 3;
    const l = v4[(gBase + info.reg) * 4 + sub];
    if (info.regR !== undefined) {
      const r = v4[(gBase + info.regR) * 4 + sub];
      cell.l = l;
      cell.r = r;
      cell.v = info.regMono !== undefined ? v4[(gBase + info.regMono) * 4 + sub] : (l + r) * 0.5;
    } else {
      cell.v = l;
    }
    if (info.packetSlot !== undefined) readPacketOutput(kernel, info.packetSlot, domain, cell);
  }
}

function syncEffectiveWithPlan(
  effView: Float64Array,
  numParams: number,
  plan: CompiledEndSyncPlan
): void {
  const { lanes, paramSlots, paramDests, effObjs, prevEff } = plan;
  const pCount = paramSlots.length;
  if (pCount === 0 || effView.length < lanes * numParams) return;
  for (let lane = 0; lane < lanes; lane++) {
    const effObj = effObjs[lane];
    const base = lane * numParams;
    for (let p = 0; p < pCount; p++) {
      const idx = base + paramSlots[p];
      const val = effView[idx];
      if (val !== prevEff[idx]) {
        prevEff[idx] = val;
        effObj[paramDests[p]] = val;
      }
    }
  }
}

function syncModActivityViews(modView: Float64Array, stacks: Engine[], monitorLane: number): void {
  if (modView.length === 0 || stacks.length === 0) return;
  const monHost = stacks[Math.max(0, Math.min(stacks.length - 1, monitorLane))];
  const firstHost = stacks[0];
  for (let i = 0; i < modView.length; i++) {
    const val = modView[i];
    monHost.modActivity[i] = val;
    if (firstHost !== monHost) firstHost.modActivity[i] = val;
  }
}

export function syncBlockEndStateWithPlan(
  kernel: DspKernelHandle,
  tape: CompiledProgramTape,
  stacks: Engine[],
  plan: CompiledEndSyncPlan,
  monitorLane: number
): void {
  const s1 = kernel.regsS1View();
  const {
    scalarSharedRegs,
    scalarSharedCells,
    shared,
    scalarPolyV4Indices,
    scalarPolyCells,
    poly,
  } = plan;
  for (let i = 0; i < scalarSharedRegs.length; i++) {
    scalarSharedCells[i].v = s1[scalarSharedRegs[i]];
  }
  for (let i = 0; i < shared.length; i++) {
    const e = shared[i];
    syncSharedSignalEnd(kernel, s1, e.info, e.domain, e.cell);
  }
  if (scalarPolyV4Indices.length > 0 || poly.length > 0) {
    const v4 = kernel.regsV4View();
    for (let i = 0; i < scalarPolyV4Indices.length; i++) {
      scalarPolyCells[i].v = v4[scalarPolyV4Indices[i]];
    }
    for (let i = 0; i < poly.length; i++) {
      syncPolyEntryEnd(kernel, v4, tape.numV4, poly[i]);
    }
  }
  syncEffectiveWithPlan(kernel.effectiveLanesView(), tape.numParams, plan);
  syncModActivityViews(kernel.modActivityView(), stacks, monitorLane);
}

export function syncBlockEndState(
  kernel: DspKernelHandle,
  tape: CompiledProgramTape,
  stacks: Engine[],
  outputs: Record<string, string>,
  monitorLane: number
): void {
  const plan = buildEndSyncPlan(tape, stacks, outputs);
  syncBlockEndStateWithPlan(kernel, tape, stacks, plan, monitorLane);
}
