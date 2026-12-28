import type { VoiceHost } from "../voiceHost";
import type { Events } from "../events";
import type { Patch } from "../model";
import { isVoiceIdleNow } from "../padSleep";
import type { ManagedPart, StepBlockTiming } from "./partStep";
import { captureVoiceFrame, type FrameHostInputs, VOICE_SNAP_FIELDS } from "./partWatch";

export function hasGeneratorTaps(track: Patch): boolean {
  const list = [track.generator, ...(track.generators ?? [])];
  for (const gen of list) {
    if (!gen) continue;
    for (const val of Object.values(gen)) {
      if (typeof val === "string" && val.length > 0) return true;
    }
  }
  return false;
}

function stepSingleVoice(
  h: VoiceHost,
  mode: number,
  edit: boolean,
  musicalTime: number,
  phase: number,
  clipPhase: number,
  dr: number[],
  events: Events,
  sleep: boolean,
  verifyAtRest: boolean
): number {
  h.mode = mode;
  h.phase = phase;
  h.clipPhase = clipPhase;
  h.edit = edit;
  h.dr = dr;
  if (!edit) h.performance.read(mode, musicalTime);
  h.idle = isVoiceIdleNow(h, events.pool[h.slot].state, sleep, edit, verifyAtRest);
  if (h.idle && h.wasIdle && edit && !h.performance.pulse) {
    h.l = h.r = 0;
    return 1;
  }
  h.wasIdle = h.idle;
  events.publish(h);
  const b = h.performance.bus;
  const goal = b.Pitch.v;
  if (h.currentPitch === undefined || !h.previousGate || h.attack) h.currentPitch = goal;
  else h.currentPitch += (goal - h.currentPitch) * h.slide;
  h.previousGate = b.Gate.v;
  b.Pitch.v = h.currentPitch;
  h.l = h.r = 0;
  return h.idle ? 1 : 0;
}

function measureSlotTailPeak(stacks: VoiceHost[], baseIdx: number, copies: number): number {
  let peak = 0;
  for (let u = 0; u < copies; u++) {
    const h = stacks[baseIdx + u];
    peak = Math.max(peak, Math.abs(h.l), Math.abs(h.r));
    for (const sig of h.tail) {
      peak = Math.max(peak, Math.abs(sig.v), Math.abs(sig.l ?? 0), Math.abs(sig.r ?? 0));
    }
  }
  return peak;
}

function clearSleepingSlotTails(stacks: VoiceHost[], baseIdx: number, copies: number): void {
  for (let u = 0; u < copies; u++) {
    const h = stacks[baseIdx + u];
    h.l = h.r = 0;
    for (const sig of h.tail) {
      sig.v = 0;
      if (sig.l != null) sig.l = sig.r = 0;
    }
  }
}

export function checkReleaseFrame(part: ManagedPart): void {
  const copies = part.track.settings.unison;
  const pool = part.events.pool;
  for (let i = 0; i < pool.length; i++) {
    const v = pool[i];
    if (v.state !== "release") continue;
    const baseIdx = i * copies;
    const peak = measureSlotTailPeak(part.stacks, baseIdx, copies);
    v.quiet = peak < 1e-5 ? v.quiet + 1 : 0;
    if (v.quiet > part.quietFrames) {
      v.state = "idle";
      if (part.family.sleep) clearSleepingSlotTails(part.stacks, baseIdx, copies);
    }
  }
}

function isSlotSilentAtWatchFrame(
  watchView: Float64Array,
  wBase: number,
  tailColsByLane: readonly Int32Array[],
  baseIdx: number,
  copies: number
): boolean {
  for (let u = 0; u < copies; u++) {
    const cols = tailColsByLane[baseIdx + u];
    if (!cols) continue;
    for (let c = 0; c < cols.length; c++) {
      if (Math.abs(watchView[wBase + cols[c]]) >= 1e-5) return false;
    }
  }
  return true;
}

export function advanceFastReleaseTailFrames(
  part: ManagedPart,
  watchView: Float64Array | null,
  wStride: number,
  tailColsByLane: readonly Int32Array[],
  framesBeforeLast: number
): void {
  if (framesBeforeLast <= 0) return;
  const copies = part.track.settings.unison;
  const pool = part.events.pool;
  for (let i = 0; i < pool.length; i++) {
    const v = pool[i];
    if (v.state !== "release") continue;
    if (!watchView || wStride === 0) {
      v.quiet += framesBeforeLast;
      continue;
    }
    const baseIdx = i * copies;
    let q = v.quiet;
    for (let f = 0, wBase = 0; f < framesBeforeLast; f++, wBase += wStride) {
      q = isSlotSilentAtWatchFrame(watchView, wBase, tailColsByLane, baseIdx, copies) ? q + 1 : 0;
    }
    v.quiet = q;
  }
}

function dispatchPadHitsForFrame(part: ManagedPart, timing: StepBlockTiming, idx: number): void {
  const pMask = !timing.mode && timing.padFiredMask ? timing.padFiredMask[idx] : 0;
  if (!pMask) return;
  for (let z = 0; z < part.pads.length; z++) {
    if ((pMask >> z) & 1) part.events.on(part.pads[z].event);
  }
}

function isNewerHeldVoice(candidate: VoiceHost, current: VoiceHost | null): boolean {
  if (!candidate.performance.bus.Gate.v) return false;
  if (!current) return true;
  return (candidate.started ?? -Infinity) > (current.started ?? -Infinity);
}

function shouldReportMainMonitor(timing: StepBlockTiming, v: VoiceHost, k: number): boolean {
  if (!timing.onMainMonitor || v.copy !== 0) return false;
  return k === 0 || Boolean(v.performance.bus.Gate.v);
}

function writeLeadSnapshotRow(
  leadSnap: Float64Array,
  idx: number,
  newestHeld: VoiceHost | null
): void {
  const lOff = idx * 4;
  if (!newestHeld) {
    leadSnap[lOff] = leadSnap[lOff + 1] = leadSnap[lOff + 2] = leadSnap[lOff + 3] = 0;
    return;
  }
  const bus = newestHeld.performance.bus;
  leadSnap[lOff] = 1;
  leadSnap[lOff + 1] = bus.Trigger.v;
  leadSnap[lOff + 2] = bus.Pitch.v;
  leadSnap[lOff + 3] = bus.Velocity.v;
}

export interface FrameVoiceScratch {
  readonly clipPhaseBuf: Float64Array;
  readonly idleMasks: Uint32Array;
  readonly voiceSnap: Float64Array;
  readonly leadSnap: Float64Array;
  readonly drScratch: [number, number, number];
}

function resolveClipPhase(part: ManagedPart, mode: number, phase: number, local: number): number {
  return mode ? phase : local / (part.track.bars || 1);
}

export function evaluatePartFrameVoices(
  part: ManagedPart,
  timing: StepBlockTiming,
  scratch: FrameVoiceScratch,
  idx: number,
  f: number,
  edit: boolean
): VoiceHost | undefined {
  part.family.clock++;
  const phase = timing.phaseBuf[idx];
  const local = timing.localBuf[idx];
  const wall = timing.wallBuf[idx];
  const clipPh = resolveClipPhase(part, timing.mode, phase, local);
  scratch.clipPhaseBuf[f] = clipPh;

  const events = part.events;
  events.begin(timing.mode, Math.floor(wall / timing.delta + 1e-5), part);
  dispatchPadHitsForFrame(part, timing, idx);

  const drFrame = scratch.drScratch;
  const drBase = idx * 3;
  drFrame[0] = timing.drBuf[drBase];
  drFrame[1] = timing.drBuf[drBase + 1];
  drFrame[2] = timing.drBuf[drBase + 2];
  const kitL = timing.hostIn.kitLBuf ? timing.hostIn.kitLBuf[idx] : 0;
  const kitR = timing.hostIn.kitRBuf ? timing.hostIn.kitRBuf[idx] : 0;
  const fBase = f * part.stacks.length * VOICE_SNAP_FIELDS;
  let mask = 0;
  let newestHeld: VoiceHost | null = null;
  let preferredMon: VoiceHost | undefined;

  for (let k = 0; k < part.stacks.length; k++) {
    const v = part.stacks[k];
    v.familyClock = part.family.clock;
    v.kitL = kitL;
    v.kitR = kitR;
    const idleBit = stepSingleVoice(
      v,
      timing.mode,
      edit,
      local * timing.length,
      phase,
      clipPh,
      drFrame,
      events,
      part.family.sleep,
      part.verifyAtRest
    );
    if (idleBit) mask |= (1 << k) >>> 0;
    captureVoiceFrame(scratch.voiceSnap, fBase, k, v);
    if (isNewerHeldVoice(v, newestHeld)) newestHeld = v;
    if (shouldReportMainMonitor(timing, v, k)) {
      preferredMon = v;
      timing.onMainMonitor!(v);
    }
  }

  scratch.idleMasks[f] = mask >>> 0;
  writeLeadSnapshotRow(scratch.leadSnap, idx, newestHeld);
  events.frame++;
  return preferredMon;
}

function sliceOptional(buf: Float64Array | null | undefined, start: number, end: number) {
  return buf ? buf.subarray(start, end) : null;
}

export function sliceFrameHostInputs(
  src: FrameHostInputs,
  offset: number,
  frames: number,
  clipPhaseBuf: Float64Array,
  baseFamilyClock: number,
  editFlag: number
): FrameHostInputs {
  if (offset === 0) return { ...src, clipPhaseBuf, baseFamilyClock, editFlag };
  let slicedSnaps: Map<string, Float64Array> | undefined;
  if (src.globalSnapshots?.size) {
    slicedSnaps = new Map();
    for (const [k, buf] of src.globalSnapshots) {
      const stride = k.endsWith(":pkt") ? 7 : 1;
      slicedSnaps.set(k, buf.subarray(offset * stride, (offset + frames) * stride));
    }
  }
  const end = offset + frames;
  return {
    transport10: src.transport10?.subarray(offset * 10, end * 10),
    phaseBuf: src.phaseBuf.subarray(offset, end),
    clipPhaseBuf,
    editFlag,
    baseFamilyClock,
    kitLBuf: sliceOptional(src.kitLBuf, offset, end),
    kitRBuf: sliceOptional(src.kitRBuf, offset, end),
    drBuf: sliceOptional(src.drBuf, offset * 3, end * 3),
    busInBuf: sliceOptional(src.busInBuf, offset, end),
    fxLBuf: sliceOptional(src.fxLBuf, offset, end),
    fxRBuf: sliceOptional(src.fxRBuf, offset, end),
    instPairsBuf: src.instPairsBuf?.map((b) => sliceOptional(b, offset * 2, end * 2)),
    instStereoFlags: src.instStereoFlags,
    instSilentFlags: src.instSilentFlags,
    fxGainBufs: src.fxGainBufs?.map((b) => sliceOptional(b, offset, end)),
    globalSnapshots: slicedSnaps,
  };
}
