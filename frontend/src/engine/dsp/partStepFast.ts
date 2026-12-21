import type { DspKernelHandle } from "../../audio/wasmInstance";
import type { VoiceHost } from "../voiceHost";
import { recordRestCheck } from "../padSleep";
import type { ManagedPart, StepBlockTiming } from "./partStep";
import {
  advanceFastReleaseTailFrames,
  checkReleaseFrame,
  evaluatePartFrameVoices,
  type FrameVoiceScratch,
  hasGeneratorTaps,
} from "./partStepVoices";
import { type CompiledWatchPlan, type ExtEvalContext, VOICE_SNAP_FIELDS } from "./partWatch";

const EMPTY_F64 = new Float64Array(0);

function hasDynamicContourMark(mark: Record<string, unknown>): boolean {
  return Boolean(mark.slides || mark.bend || mark.vibrato || mark.trill || mark.dynamics);
}

function hasDynamicExpressionMark(mark: Record<string, unknown> | undefined): boolean {
  if (!mark) return false;
  if (hasDynamicContourMark(mark)) return true;
  if (mark.pressureEnd !== undefined && mark.pressureEnd !== (mark.pressure ?? 0)) return true;
  if (mark.timbreEnd !== undefined && mark.timbreEnd !== (mark.timbre ?? 0)) return true;
  return false;
}

function arePoolSlotsStationary(part: ManagedPart, remFrames: number): boolean {
  const endFrame = part.events.frame + remFrames - 1;
  for (const v of part.events.pool) {
    if (v.state === "held" && (endFrame >= v.off || hasDynamicExpressionMark(v.mark))) {
      return false;
    }
  }
  return true;
}

function isVoiceStackStationary(
  part: ManagedPart,
  h: VoiceHost,
  mode: number,
  edit: boolean
): boolean {
  if (h.performance.bus.Trigger.v > 0 || h.performance.pulse > 0 || h.attack) return false;
  if (part.verifyAtRest && !h.idleChecked) return false;
  if (h.previousGate && h.currentPitch !== h.performance.bus.Pitch.v) return false;
  return edit || !h.performance.phrases[mode]?.length;
}

function areVoiceStacksStationary(part: ManagedPart, mode: number, edit: boolean): boolean {
  for (let k = 0; k < part.stacks.length; k++) {
    if (!isVoiceStackStationary(part, part.stacks[k], mode, edit)) return false;
  }
  return true;
}

function isWallMonotonicAndHitFree(
  timing: StepBlockTiming,
  offset: number,
  frames: number
): boolean {
  const wall = timing.wallBuf;
  for (let f = 1; f < frames; f++) {
    if (wall[offset + f] < wall[offset + f - 1]) return false;
  }
  if (!timing.mode && timing.padFiredMask) {
    const masks = timing.padFiredMask;
    for (let f = 1; f < frames; f++) {
      if (masks[offset + f] !== 0) return false;
    }
  }
  return true;
}

function canReplicateRemainingFrames(
  part: ManagedPart,
  timing: StepBlockTiming,
  offset: number,
  frames: number,
  edit: boolean
): boolean {
  const rem = frames - 1;
  if (rem <= 0) return false;
  if (!edit && hasGeneratorTaps(part.track)) return false;
  if (!isWallMonotonicAndHitFree(timing, offset, frames)) return false;

  const lastIdx = offset + rem;
  const localEnd = Math.floor(timing.wallBuf[lastIdx] / timing.delta + 1e-5);
  const events = part.events;
  if (localEnd < events.local) return false;
  if (edit) {
    const rows = events.programs[timing.mode];
    if (events.index < rows.length && rows[events.index].start <= localEnd) return false;
  }
  return arePoolSlotsStationary(part, rem) && areVoiceStacksStationary(part, timing.mode, edit);
}

function replicateSnapRows(buf: Float64Array, rowWidth: number, frames: number): void {
  let filled = 1;
  while (filled < frames) {
    const copyRows = Math.min(filled, frames - filled);
    buf.copyWithin(filled * rowWidth, 0, copyRows * rowWidth);
    filled += copyRows;
  }
}

function replicateLeadRows(leadSnap: Float64Array, offset: number, frames: number): void {
  const b0 = offset * 4;
  const v0 = leadSnap[b0];
  const v1 = leadSnap[b0 + 1];
  const v2 = leadSnap[b0 + 2];
  const v3 = leadSnap[b0 + 3];
  for (let f = 1; f < frames; f++) {
    const b = (offset + f) * 4;
    leadSnap[b] = v0;
    leadSnap[b + 1] = v1;
    leadSnap[b + 2] = v2;
    leadSnap[b + 3] = v3;
  }
}

function fastForwardStationaryTail(
  part: ManagedPart,
  timing: StepBlockTiming,
  scratch: FrameVoiceScratch,
  offset: number,
  frames: number
): void {
  const rem = frames - 1;
  const invBars = 1 / (part.track.bars || 1);
  for (let f = 1; f < frames; f++) {
    const idx = offset + f;
    scratch.clipPhaseBuf[f] = timing.mode ? timing.phaseBuf[idx] : timing.localBuf[idx] * invBars;
  }
  scratch.idleMasks.fill(scratch.idleMasks[0], 1, frames);
  replicateSnapRows(scratch.voiceSnap, part.stacks.length * VOICE_SNAP_FIELDS, frames);
  replicateLeadRows(scratch.leadSnap, offset, frames);

  const lastIdx = offset + rem;
  part.family.clock += rem;
  part.events.frame += rem;
  part.events.local = Math.floor(timing.wallBuf[lastIdx] / timing.delta + 1e-5);

  const drBase = lastIdx * 3;
  scratch.drScratch[0] = timing.drBuf[drBase];
  scratch.drScratch[1] = timing.drBuf[drBase + 1];
  scratch.drScratch[2] = timing.drBuf[drBase + 2];
  const lastPhase = timing.phaseBuf[lastIdx];
  const lastClip = scratch.clipPhaseBuf[rem];
  const kitL = timing.hostIn.kitLBuf ? timing.hostIn.kitLBuf[lastIdx] : 0;
  const kitR = timing.hostIn.kitRBuf ? timing.hostIn.kitRBuf[lastIdx] : 0;
  for (let k = 0; k < part.stacks.length; k++) {
    const v = part.stacks[k];
    v.familyClock = part.family.clock;
    v.phase = lastPhase;
    v.clipPhase = lastClip;
    v.kitL = kitL;
    v.kitR = kitR;
  }
}

export function evaluateSubChunkVoices(
  part: ManagedPart,
  timing: StepBlockTiming,
  scratch: FrameVoiceScratch,
  offset: number,
  frames: number,
  edit: boolean
): { hasReleasing: boolean; preferredMon: VoiceHost | undefined } {
  let hasReleasing = Boolean(part.verifyAtRest && !part.allVoicesChecked);
  let preferredMon = evaluatePartFrameVoices(part, timing, scratch, offset, 0, edit);
  if (!hasReleasing && part.events.pool.some((p: { state: string }) => p.state === "release")) {
    hasReleasing = true;
  }
  if (frames <= 1) return { hasReleasing, preferredMon };

  if (canReplicateRemainingFrames(part, timing, offset, frames, edit)) {
    fastForwardStationaryTail(part, timing, scratch, offset, frames);
    return { hasReleasing, preferredMon };
  }

  for (let f = 1; f < frames; f++) {
    const mon = evaluatePartFrameVoices(part, timing, scratch, offset + f, f, edit);
    if (mon) preferredMon = mon;
    if (!hasReleasing && part.events.pool.some((p: { state: string }) => p.state === "release")) {
      hasReleasing = true;
    }
  }
  return { hasReleasing, preferredMon };
}

export function applyPartEndpointPair(
  part: ManagedPart,
  instoutStereo: boolean | null,
  a: number,
  b: number
): void {
  part.a = a;
  part.b = b;
  if (part.family.speaker) {
    part.family.output.l = a;
    part.family.output.r = b;
  }
  if (instoutStereo !== null) {
    const existing = part.family.pair;
    if (existing) {
      existing.l = a;
      existing.r = b;
      existing.stereo = instoutStereo;
    } else {
      part.family.pair = { l: a, r: b, stereo: instoutStereo };
    }
  }
}

function replayFrameWatch(
  watchPlan: CompiledWatchPlan,
  watchView: Float64Array | null,
  wStride: number,
  f: number,
  evalCtx: ExtEvalContext
): void {
  if (watchView && wStride > 0) {
    const wBase = f * wStride;
    for (let wi = 0; wi < wStride; wi++) watchPlan.appliers[wi](watchView, wBase, f, evalCtx);
  }
  for (const fn of watchPlan.fallbackReplacers) fn(f, evalCtx);
}

function advancePadQuietPrefix(
  part: ManagedPart,
  outL: Float64Array,
  outR: Float64Array,
  prefixFrames: number
): void {
  const allIdle = part.events.pool.every((v: { state: string }) => v.state === "idle");
  if (!allIdle || !part.isPad || !part.family.sleep) return;
  for (let f = 0; f < prefixFrames; f++) {
    const silent = Math.abs(outL[f]) <= 1e-6 && Math.abs(outR[f]) <= 1e-6;
    if (!part.trackIdleChecked) {
      part.trackIdleChecked = true;
      part.canTrackSleep = silent;
    }
    part.trackQuiet = silent ? (part.trackQuiet ?? 0) + 1 : 0;
  }
}

function commitFastOutputsNoCallbacks(
  part: ManagedPart,
  blockL: Float64Array,
  blockR: Float64Array,
  instoutStereo: boolean | null,
  outL: Float64Array,
  outR: Float64Array,
  blockOffset: number,
  segFrames: number
): void {
  if (segFrames <= 0) return;
  blockL.set(outL, blockOffset);
  blockR.set(outR, blockOffset);
  let pk = part.peak;
  for (let f = 0; f < segFrames; f++) {
    pk = Math.max(Math.abs(outL[f]), Math.abs(outR[f]), pk * 0.9999);
  }
  part.peak = pk;
  applyPartEndpointPair(part, instoutStereo, outL[segFrames - 1], outR[segFrames - 1]);
  advancePadQuietPrefix(part, outL, outR, segFrames - 1);
  recordRestCheck(part);
}

function canUseFastBlockWatch(
  part: ManagedPart,
  watchPlan: CompiledWatchPlan,
  watchView: Float64Array | null,
  wStride: number,
  segFrames: number
): boolean {
  if (part.tap || watchPlan.fallbackReplacers.length > 0 || segFrames <= 1) return false;
  if (!part.visuals) return true;
  return part.visuals.sampleWatchBlock?.(watchView ?? EMPTY_F64, wStride, segFrames - 1) === true;
}

function commitSlowPerFrameOutputs(
  part: ManagedPart,
  blockL: Float64Array,
  blockR: Float64Array,
  instoutStereo: boolean | null,
  outL: Float64Array,
  outR: Float64Array,
  evalCtx: ExtEvalContext,
  watchPlan: CompiledWatchPlan,
  watchView: Float64Array | null,
  wStride: number,
  blockOffset: number,
  segFrames: number,
  needTail: boolean
): void {
  for (let f = 0; f < segFrames; f++) {
    const idx = blockOffset + f;
    const a = outL[f];
    const b = outR[f];
    blockL[idx] = a;
    blockR[idx] = b;
    applyPartEndpointPair(part, instoutStereo, a, b);
    part.peak = Math.max(Math.abs(a), Math.abs(b), part.peak * 0.9999);
    recordRestCheck(part);
    replayFrameWatch(watchPlan, watchView, wStride, f, evalCtx);
    part.tap?.sample();
    part.visuals?.sample();
    if (needTail) checkReleaseFrame(part);
  }
}

export function commitPartSegmentOutputs(
  kernel: DspKernelHandle,
  part: ManagedPart,
  blockL: Float64Array,
  blockR: Float64Array,
  instoutStereo: boolean | null,
  evalCtx: ExtEvalContext,
  watchPlan: CompiledWatchPlan,
  blockOffset: number,
  segFrames: number,
  needTail: boolean
): void {
  const outL = kernel.outLF64View(segFrames);
  const outR = kernel.outRF64View(segFrames);
  const wStride = watchPlan.targetCount;
  if (!needTail && !part.tap && !part.visuals && wStride === 0) {
    commitFastOutputsNoCallbacks(
      part,
      blockL,
      blockR,
      instoutStereo,
      outL,
      outR,
      blockOffset,
      segFrames
    );
    return;
  }
  const watchView = wStride > 0 ? kernel.watchStreamView(segFrames) : null;
  if (!canUseFastBlockWatch(part, watchPlan, watchView, wStride, segFrames)) {
    commitSlowPerFrameOutputs(
      part,
      blockL,
      blockR,
      instoutStereo,
      outL,
      outR,
      evalCtx,
      watchPlan,
      watchView,
      wStride,
      blockOffset,
      segFrames,
      needTail
    );
    return;
  }
  if (needTail) {
    advanceFastReleaseTailFrames(part, watchView, wStride, watchPlan.tailColsByLane, segFrames - 1);
  }
  commitFastOutputsNoCallbacks(
    part,
    blockL,
    blockR,
    instoutStereo,
    outL,
    outR,
    blockOffset,
    segFrames
  );
  replayFrameWatch(watchPlan, watchView, wStride, segFrames - 1, evalCtx);
  part.visuals?.sample();
  if (needTail) checkReleaseFrame(part);
}
