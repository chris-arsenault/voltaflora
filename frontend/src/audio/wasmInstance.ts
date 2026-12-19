// AudioWorklet-safe synchronous wrapper over the compiled dsp_kernel WebAssembly.Module.
// Contains zero DOM, fetch, or top-level Node module imports so it bundles cleanly into
// AudioWorkletGlobalScope, browser main thread, and Node/Vitest alike.

import type { DspWasmExports } from "./wasmAbi";
import {
  canInstantiateWasmSync,
  EMPTY_F64,
  getSharedExports,
  hasWasmModule,
  type ProgramCounts,
  registerWasmBase64Fallback,
  registerWasmModule,
  resolveProgramCounts,
  sliceStreamView,
} from "./wasmModuleStore";

export { canInstantiateWasmSync, hasWasmModule, registerWasmBase64Fallback, registerWasmModule };

const cleanupRegistry =
  typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<{ exports: DspWasmExports; ptr: number }>(({ exports, ptr }) => {
        exports.kernel_destroy(ptr);
      })
    : null;

export class DspKernelHandle {
  private readonly exports: DspWasmExports;
  private ptr: number;
  private paramCount = 0;
  private modCount = 0;
  private v4Count = 0;
  private s1Count = 0;
  private groupCount = 1;
  private extTargetCount = 0;
  private extMaxFrames = 0;
  private watchTargetCount = 0;
  private watchMaxFrames = 0;
  private maxOutFrames = 0;

  private cachedBuffer: ArrayBufferLike | null = null;
  private cachedExtStream: Float64Array | null = null;
  private cachedWatchStream: Float64Array | null = null;
  private cachedEffectiveParams: Float64Array | null = null;
  private cachedEffectiveLanes: Float64Array | null = null;
  private cachedActualParams: Float64Array | null = null;
  private cachedModActivity: Float64Array | null = null;
  private cachedModDepths: Float64Array | null = null;
  private cachedUseBaseline: Uint8Array | null = null;
  private cachedBaselines: Float64Array | null = null;
  private cachedRegsV4: Float64Array | null = null;
  private cachedRegsS1: Float64Array | null = null;
  private cachedOutLF64: Float64Array | null = null;
  private cachedOutRF64: Float64Array | null = null;

  constructor(sampleRate: number) {
    this.exports = getSharedExports();
    this.ptr = this.exports.kernel_create(sampleRate) >>> 0;
    if (!this.ptr) throw new Error("Failed to allocate DSP WASM kernel instance.");
    cleanupRegistry?.register(this, { exports: this.exports, ptr: this.ptr }, this);
  }

  private ensureFreshBuffer(): ArrayBufferLike {
    const buf = this.exports.memory.buffer;
    if (buf !== this.cachedBuffer) {
      this.clearCachedViews();
      this.cachedBuffer = buf;
    }
    return buf;
  }

  private clearCachedViews(): void {
    this.cachedExtStream = null;
    this.cachedWatchStream = null;
    this.cachedEffectiveParams = null;
    this.cachedEffectiveLanes = null;
    this.cachedActualParams = null;
    this.cachedModActivity = null;
    this.cachedModDepths = null;
    this.cachedUseBaseline = null;
    this.cachedBaselines = null;
    this.cachedRegsV4 = null;
    this.cachedRegsS1 = null;
    this.cachedOutLF64 = null;
    this.cachedOutRF64 = null;
  }

  get instanceToken(): object {
    return this.exports;
  }

  destroy(): void {
    if (!this.ptr) return;
    cleanupRegistry?.unregister(this);
    this.clearCachedViews();
    this.exports.kernel_destroy(this.ptr);
    this.ptr = 0;
  }

  loadProgram(words: Uint32Array, consts: Float64Array, counts?: ProgramCounts): void {
    const ex = this.exports;
    ex.kernel_prepare_upload(this.ptr, words.length, consts.length);
    if (words.length > 0) {
      new Uint32Array(
        ex.memory.buffer,
        ex.kernel_upload_words_ptr(this.ptr) >>> 0,
        words.length
      ).set(words);
    }
    if (consts.length > 0) {
      new Float64Array(
        ex.memory.buffer,
        ex.kernel_upload_consts_ptr(this.ptr) >>> 0,
        consts.length
      ).set(consts);
    }
    if (!ex.kernel_load_program(this.ptr)) {
      throw new Error("Invalid DSP hyperkernel program tape.");
    }
    const resolved = resolveProgramCounts(words, counts);
    this.paramCount = resolved.params;
    this.modCount = resolved.mods;
    this.v4Count = resolved.v4;
    this.s1Count = resolved.s1;
    const lanes = Math.max(1, Math.min(32, resolved.lanes ?? words[5] ?? 4));
    this.groupCount = Math.ceil(lanes / 4);
    this.clearCachedViews();
    this.cachedBuffer = ex.memory.buffer;
  }

  setParam(idx: number, normValue: number): void {
    this.exports.kernel_set_param(this.ptr, idx, normValue);
  }

  setModDepth(modIdx: number, depth: number): void {
    if (modIdx < 0 || modIdx >= this.modCount) return;
    const buf = this.ensureFreshBuffer();
    if (!this.cachedModDepths) {
      const ptr = this.exports.kernel_mod_depths_ptr(this.ptr) >>> 0;
      this.cachedModDepths = new Float64Array(buf, ptr, this.modCount);
    }
    this.cachedModDepths[modIdx] = depth;
  }

  setBaseline(idx: number, enabled: boolean, normValue: number): void {
    if (idx < 0 || idx >= this.paramCount) return;
    const buf = this.ensureFreshBuffer();
    if (!this.cachedUseBaseline || !this.cachedBaselines) {
      const usePtr = this.exports.kernel_use_baseline_ptr(this.ptr) >>> 0;
      const basePtr = this.exports.kernel_baselines_ptr(this.ptr) >>> 0;
      this.cachedUseBaseline = new Uint8Array(buf, usePtr, this.paramCount);
      this.cachedBaselines = new Float64Array(buf, basePtr, this.paramCount);
    }
    this.cachedUseBaseline[idx] = enabled ? 1 : 0;
    this.cachedBaselines[idx] = normValue;
  }

  setActiveLanes(activeLanes: number, monitorLane = 0): void {
    this.exports.kernel_set_active_lanes(this.ptr, activeLanes, monitorLane);
  }

  setLaneIdleMask(idleMask: number): void {
    this.exports.kernel_set_lane_idle_mask(this.ptr, idleMask >>> 0);
  }

  configureExtStream(targetTriples: Uint32Array, maxFrames: number): void {
    const n = (targetTriples.length / 3) | 0;
    const ex = this.exports;
    ex.kernel_prepare_ext_stream(this.ptr, n, maxFrames);
    if (n > 0) {
      new Uint32Array(ex.memory.buffer, ex.kernel_ext_targets_ptr(this.ptr) >>> 0, n * 3).set(
        targetTriples.subarray(0, n * 3)
      );
    }
    ex.kernel_commit_ext_targets(this.ptr, n);
    this.extTargetCount = n;
    this.extMaxFrames = maxFrames;
    this.cachedExtStream = null;
  }

  extStreamView(frames = this.extMaxFrames): Float64Array {
    if (!this.extTargetCount || frames <= 0) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    const ptr = this.exports.kernel_ext_stream_ptr(this.ptr) >>> 0;
    if (!this.cachedExtStream && this.extMaxFrames > 0 && ptr) {
      this.cachedExtStream = new Float64Array(buf, ptr, this.extTargetCount * this.extMaxFrames);
    }
    return sliceStreamView(buf, this.cachedExtStream, ptr, this.extTargetCount * frames);
  }

  setExtFrames(frames: number): void {
    this.exports.kernel_set_ext_frames(this.ptr, frames);
  }

  configureWatchStream(targetTriples: Uint32Array, maxFrames: number): void {
    const n = (targetTriples.length / 3) | 0;
    const ex = this.exports;
    ex.kernel_prepare_watch_stream(this.ptr, n, maxFrames);
    if (n > 0) {
      new Uint32Array(ex.memory.buffer, ex.kernel_watch_targets_ptr(this.ptr) >>> 0, n * 3).set(
        targetTriples.subarray(0, n * 3)
      );
    }
    ex.kernel_commit_watch_targets(this.ptr, n);
    this.watchTargetCount = n;
    this.watchMaxFrames = maxFrames;
    this.cachedWatchStream = null;
  }

  watchStreamView(frames = this.watchMaxFrames): Float64Array {
    if (!this.watchTargetCount || frames <= 0) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    const ptr = this.exports.kernel_watch_stream_ptr(this.ptr) >>> 0;
    if (!this.cachedWatchStream && this.watchMaxFrames > 0 && ptr) {
      this.cachedWatchStream = new Float64Array(
        buf,
        ptr,
        this.watchTargetCount * this.watchMaxFrames
      );
    }
    return sliceStreamView(buf, this.cachedWatchStream, ptr, this.watchTargetCount * frames);
  }

  configureEndSync(pairs: Uint32Array): void {
    const pairCount = (pairs.length / 2) | 0;
    const ex = this.exports;
    ex.kernel_prepare_end_sync(this.ptr, pairCount);
    if (pairCount > 0) {
      new Uint32Array(ex.memory.buffer, ex.kernel_end_sync_ptr(this.ptr) >>> 0, pairCount * 2).set(
        pairs.subarray(0, pairCount * 2)
      );
    }
    ex.kernel_commit_end_sync(this.ptr, pairCount);
  }

  uploadSlab(slabId: number, sampleRate: number, left: Float32Array, right?: Float32Array): void {
    const stereo = Boolean(right && right !== left && right.length === left.length);
    const channels = stereo ? 2 : 1;
    const frames = left.length;
    const dstPtr =
      this.exports.kernel_alloc_slab(this.ptr, slabId, channels, sampleRate, frames) >>> 0;
    if (!dstPtr || frames === 0) return;
    const dst = new Float32Array(this.exports.memory.buffer, dstPtr, frames * channels);
    if (!stereo) {
      dst.set(left);
      return;
    }
    const rCh = right!;
    for (let i = 0; i < frames; i++) {
      dst[i * 2] = left[i];
      dst[i * 2 + 1] = rCh[i];
    }
  }

  freeSlab(slabId: number): void {
    this.exports.kernel_free_slab(this.ptr, slabId);
  }

  effectiveParamsView(): Float64Array {
    if (!this.paramCount) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    this.cachedEffectiveParams ??= new Float64Array(
      buf,
      this.exports.kernel_effective_ptr(this.ptr) >>> 0,
      this.paramCount
    );
    return this.cachedEffectiveParams;
  }

  effectiveLanesView(): Float64Array {
    if (!this.paramCount) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    this.cachedEffectiveLanes ??= new Float64Array(
      buf,
      this.exports.kernel_effective_lanes_ptr(this.ptr) >>> 0,
      this.groupCount * 4 * this.paramCount
    );
    return this.cachedEffectiveLanes;
  }

  actualParamsView(): Float64Array {
    if (!this.paramCount) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    this.cachedActualParams ??= new Float64Array(
      buf,
      this.exports.kernel_actual_ptr(this.ptr) >>> 0,
      this.paramCount
    );
    return this.cachedActualParams;
  }

  modActivityView(): Float64Array {
    if (!this.modCount) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    this.cachedModActivity ??= new Float64Array(
      buf,
      this.exports.kernel_mod_activity_ptr(this.ptr) >>> 0,
      this.modCount
    );
    return this.cachedModActivity;
  }

  regsV4View(): Float64Array {
    if (!this.v4Count) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    this.cachedRegsV4 ??= new Float64Array(
      buf,
      this.exports.kernel_regs_v4_ptr(this.ptr) >>> 0,
      this.v4Count * this.groupCount * 4
    );
    return this.cachedRegsV4;
  }

  regsS1View(): Float64Array {
    if (!this.s1Count) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    this.cachedRegsS1 ??= new Float64Array(
      buf,
      this.exports.kernel_regs_s1_ptr(this.ptr) >>> 0,
      this.s1Count
    );
    return this.cachedRegsS1;
  }

  stateSlotView(slot: number): Float64Array {
    const len = this.exports.kernel_state_slot_len(this.ptr, slot);
    if (!len) return EMPTY_F64;
    const ptr = this.exports.kernel_state_slot_ptr(this.ptr, slot) >>> 0;
    return ptr ? new Float64Array(this.exports.memory.buffer, ptr, len) : EMPTY_F64;
  }

  stepFrames(frames: number): void {
    if (frames <= 0) return;
    if (frames > this.maxOutFrames) {
      this.maxOutFrames = frames;
      this.cachedOutLF64 = null;
      this.cachedOutRF64 = null;
    }
    this.exports.kernel_render(this.ptr, frames);
  }

  private viewOutF64(
    frames: number,
    cached: Float64Array | null,
    getPtr: () => number,
    save: (v: Float64Array) => void
  ): Float64Array {
    if (frames <= 0) return EMPTY_F64;
    const buf = this.ensureFreshBuffer();
    const cap = Math.max(this.maxOutFrames, frames);
    const v = !cached || cached.length < frames ? new Float64Array(buf, getPtr(), cap) : cached;
    if (v !== cached) save(v);
    return frames === v.length ? v : v.subarray(0, frames);
  }

  outLF64View(frames: number): Float64Array {
    return this.viewOutF64(
      frames,
      this.cachedOutLF64,
      () => this.exports.kernel_out_l_f64_ptr(this.ptr) >>> 0,
      (v) => (this.cachedOutLF64 = v)
    );
  }

  outRF64View(frames: number): Float64Array {
    return this.viewOutF64(
      frames,
      this.cachedOutRF64,
      () => this.exports.kernel_out_r_f64_ptr(this.ptr) >>> 0,
      (v) => (this.cachedOutRF64 = v)
    );
  }

  renderInto(left: Float32Array, right: Float32Array): void {
    const frames = left.length;
    if (frames === 0) return;
    this.stepFrames(frames);
    const ex = this.exports;
    const buf = ex.memory.buffer;
    left.set(new Float32Array(buf, ex.kernel_out_l_ptr(this.ptr) >>> 0, frames));
    right.set(new Float32Array(buf, ex.kernel_out_r_ptr(this.ptr) >>> 0, frames));
  }
}
