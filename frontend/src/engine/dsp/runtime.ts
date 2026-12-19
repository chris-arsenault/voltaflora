import { syncSlabsToKernel } from "../../audio/slabRegistry";
import { canInstantiateWasmSync, DspKernelHandle } from "../../audio/wasmInstance";
import { resolveAnalog } from "../../modules/analog";
import type { Patch } from "../model";
import { clamp } from "../values";
import { compileTracedPatch, type CompileTracedOptions } from "./compiler";
import { analogCircuitToIndex } from "./paramEncoding";
import type { CompiledProgramTape, StatePropertyBinding } from "./types";

export function sliceForLane(
  kernel: DspKernelHandle,
  b: { slot: number; poly: boolean; perLaneLen: number },
  lane: number
): Float64Array {
  const full = kernel.stateSlotView(b.slot);
  if (!b.poly) return full.subarray(0, b.perLaneLen);
  const start = lane * b.perLaneLen;
  return full.subarray(start, start + b.perLaneLen);
}

function collectExistingStateSeeds(
  target: Record<string, unknown>,
  bindings: readonly StatePropertyBinding[]
): Array<[StatePropertyBinding, unknown]> {
  const seeds: Array<[StatePropertyBinding, unknown]> = [];
  for (const b of bindings) {
    if (!b.accessor.set || !Object.hasOwn(target, b.prop)) continue;
    const desc = Object.getOwnPropertyDescriptor(target, b.prop);
    if (desc && "value" in desc && desc.value !== undefined) seeds.push([b, desc.value]);
  }
  return seeds;
}

export function bindNodeStateObject(
  getKernel: DspKernelHandle | (() => DspKernelHandle | null),
  target: Record<string, unknown>,
  bindings: readonly StatePropertyBinding[],
  lane: number,
  seedFromExisting = false
): Record<string, unknown> {
  const resolveKernel = typeof getKernel === "function" ? getKernel : () => getKernel;
  const seeds = seedFromExisting ? collectExistingStateSeeds(target, bindings) : [];
  for (const b of bindings) {
    Object.defineProperty(target, b.prop, {
      enumerable: true,
      configurable: true,
      get: () => {
        const k = resolveKernel();
        return k ? b.accessor.get(sliceForLane(k, b, lane), k) : 0;
      },
      set: b.accessor.set
        ? (v: unknown) => {
            const k = resolveKernel();
            if (k) b.accessor.set!(sliceForLane(k, b, lane), v);
          }
        : undefined,
    });
  }
  const kNow = resolveKernel();
  if (kNow) {
    for (const [b, val] of seeds) b.accessor.set!(sliceForLane(kNow, b, lane), val);
  }
  return target;
}

export function bindMetersObject(
  getKernel: DspKernelHandle | (() => DspKernelHandle | null),
  target: Record<string, number>,
  meterSlots: ReadonlyMap<string, { slot: number; offset: number }>
): Record<string, number> {
  const resolveKernel = typeof getKernel === "function" ? getKernel : () => getKernel;
  for (const [key, info] of meterSlots) {
    const existing = Object.getOwnPropertyDescriptor(target, key);
    const seed = existing && "value" in existing ? Number(existing.value) : 0;
    Object.defineProperty(target, key, {
      enumerable: true,
      configurable: true,
      get: () => {
        const k = resolveKernel();
        return k ? (k.stateSlotView(info.slot)[info.offset] ?? 0) : 0;
      },
      set: (v: number) => {
        const k = resolveKernel();
        if (!k) return;
        const view = k.stateSlotView(info.slot);
        if (info.offset < view.length) view[info.offset] = Number(v);
      },
    });
    const kNow = resolveKernel();
    if (kNow && Number.isFinite(seed) && seed !== 0) {
      const view = kNow.stateSlotView(info.slot);
      if (info.offset < view.length) view[info.offset] = seed;
    }
  }
  return target;
}

export class TracedGraphRuntime {
  private kernelHandle: DspKernelHandle | null = null;
  private currentTape: CompiledProgramTape | null = null;
  private lastSettings: { unison?: number; detune?: number; width?: number; phase?: number } = {};
  private pendingOps: Array<(k: DspKernelHandle) => void> = [];
  retraceCount = 0;

  constructor(readonly sr: number) {
    if (canInstantiateWasmSync()) {
      this.kernelHandle = new DspKernelHandle(sr);
    }
  }

  get hasKernel(): boolean {
    return this.kernelHandle !== null;
  }

  peekKernel(): DspKernelHandle | null {
    if (!this.kernelHandle && canInstantiateWasmSync()) return this.ensureKernel();
    return this.kernelHandle;
  }

  get kernel(): DspKernelHandle {
    return this.ensureKernel();
  }

  ensureKernel(): DspKernelHandle {
    if (this.kernelHandle) return this.kernelHandle;
    const k = new DspKernelHandle(this.sr);
    this.kernelHandle = k;
    if (this.currentTape) {
      k.loadProgram(this.currentTape.words, this.currentTape.consts);
      this.initDefaultUnisonVoices(this.lastSettings, this.currentTape.activeLanes);
      for (const op of this.pendingOps) op(k);
      this.pendingOps.length = 0;
      syncSlabsToKernel(k);
    }
    return k;
  }

  get tape(): CompiledProgramTape | null {
    return this.currentTape;
  }

  destroy(): void {
    this.kernelHandle?.destroy();
    this.kernelHandle = null;
  }

  compile(g: Patch, opts: Omit<CompileTracedOptions, "sr">): CompiledProgramTape {
    const tape = compileTracedPatch(g, { ...opts, sr: this.sr });
    this.currentTape = tape;
    this.lastSettings = g.settings ?? {};
    this.pendingOps.length = 0;
    this.retraceCount++;
    const k = this.peekKernel();
    if (k) {
      k.loadProgram(tape.words, tape.consts);
      this.initDefaultUnisonVoices(this.lastSettings, tape.activeLanes);
      syncSlabsToKernel(k);
    }
    return tape;
  }

  private runOrDefer(fn: (k: DspKernelHandle) => void): void {
    const k = this.peekKernel();
    if (k) fn(k);
    else this.pendingOps.push(fn);
  }

  private initDefaultUnisonVoices(
    settings: { unison?: number; detune?: number; width?: number; phase?: number },
    lanes: number
  ): void {
    const unison = Math.max(1, settings.unison ?? 1);
    const detune = settings.detune ?? 0;
    const width = settings.width ?? 0;
    const phase = settings.phase ?? 0;
    for (let lane = 0; lane < lanes; lane++) {
      const u = lane % unison;
      const pos = unison === 1 ? 0 : (2 * u) / (unison - 1) - 1;
      this.writeExternalVoice("note.__left", lane, Math.sqrt(Math.max(0, 1 - pos * width)));
      this.writeExternalVoice("note.__right", lane, Math.sqrt(Math.max(0, 1 + pos * width)));
      this.writeExternalVoice("note.__detune", lane, (pos * detune) / 100);
      this.writeExternalVoice("note.__seed", lane, phase * (u / unison));
      this.writeExternalVoice("note.__active", lane, 1);
    }
  }

  setKnob(nodeId: string, paramKey: string, normValue: number): boolean {
    const slot = this.currentTape?.paramSlots.get(`${nodeId}.${paramKey}`);
    if (slot === undefined) return false;
    const clamped = clamp(normValue, 0, 1);
    this.runOrDefer((k) => k.setParam(slot, clamped));
    return true;
  }

  setModDepth(routeIdx: number, depth: number): void {
    this.runOrDefer((k) => k.setModDepth(routeIdx, depth));
  }

  setBypass(nodeId: string, bypass: boolean): boolean {
    const slot = this.currentTape?.bypassSlots.get(nodeId);
    if (slot === undefined) return false;
    const v = bypass ? 1 : 0;
    this.runOrDefer((k) => k.setParam(slot, v));
    return true;
  }

  setAnalog(nodeId: string, rawAnalog: unknown, isFilter: boolean): boolean {
    const slots = this.currentTape?.analogSlots.get(nodeId);
    if (!slots) return false;
    const cfg = resolveAnalog(rawAnalog, isFilter);
    this.runOrDefer((k) => {
      k.setParam(slots.on, cfg.on ? 1 : 0);
      k.setParam(slots.tol, cfg.tol);
      k.setParam(slots.drift, cfg.drift);
      k.setParam(slots.warmth, cfg.warmth);
      k.setParam(slots.circuit, analogCircuitToIndex(cfg.circuit) / 3);
      k.setParam(slots.track, cfg.track);
    });
    return true;
  }

  updateLiveTable(nodeId: string, tag: string, values: ArrayLike<number>): boolean {
    const slot = this.currentTape?.liveTables.get(`${nodeId}:${tag}`);
    if (slot === undefined) return false;
    const copy = Float64Array.from(values);
    this.runOrDefer((k) => {
      const view = k.stateSlotView(slot);
      const n = Math.min(view.length, copy.length);
      for (let i = 0; i < n; i++) view[i] = copy[i];
    });
    return true;
  }

  setAutomationBaseline(destKey: string, enabled: boolean, normValue: number): void {
    const slot = this.currentTape?.paramSlots.get(destKey);
    if (slot === undefined) return;
    const clamped = clamp(normValue, 0, 1);
    this.runOrDefer((k) => k.setBaseline(slot, enabled, clamped));
  }

  writeExternalShared(key: string, value: number): void {
    const info = this.currentTape?.signalRegs.get(key);
    if (!info || info.poly) return;
    this.runOrDefer((k) => {
      k.regsS1View()[info.reg] = value;
    });
  }

  writeExternalVoice(key: string, lane: number, value: number): void {
    const tape = this.currentTape;
    const info = tape?.signalRegs.get(key);
    if (!info || !info.poly || !tape) return;
    const g = lane >> 2;
    const sub = lane & 3;
    const idx = (g * tape.numV4 + info.reg) * 4 + sub;
    this.runOrDefer((k) => {
      k.regsV4View()[idx] = value;
    });
  }

  prepareBlock(frames: number): void {
    const k = this.ensureKernel();
    if (this.currentTape) {
      for (const hook of this.currentTape.blockHooks) {
        hook({ kernel: k, sr: this.sr, frames });
      }
    }
    syncSlabsToKernel(k);
  }

  stepFrames(frames: number): void {
    this.prepareBlock(frames);
    this.ensureKernel().stepFrames(frames);
  }

  render(left: Float32Array, right: Float32Array): void {
    this.prepareBlock(left.length);
    this.ensureKernel().renderInto(left, right);
  }
}
