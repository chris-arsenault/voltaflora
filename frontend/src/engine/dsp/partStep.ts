import type { DspKernelHandle } from "../../audio/wasmInstance";
import { monitorVoice } from "../../audio/visualFeed";
import type { StereoPair } from "../../modules/summer";
import type { Engine } from "../engine";
import type { Events } from "../events";
import type { KitRowSlot } from "../kitSchedule";
import type { Lane, Mapping, ModuleNode, Session, Signal } from "../model";
import type { resolve } from "../voices";
import { commitPartSegmentOutputs, evaluateSubChunkVoices } from "./partStepFast";
import { hasGeneratorTaps, sliceFrameHostInputs } from "./partStepVoices";
import {
  automationSpanForTrack,
  buildEndSyncPlan,
  buildExtStreamPlan,
  buildWatchStreamPlan,
  type CompiledEndSyncPlan,
  type CompiledExtPlan,
  type CompiledWatchPlan,
  type ExtEvalContext,
  type FrameHostInputs,
  installExtPlan,
  syncBlockEndStateWithPlan,
  VOICE_SNAP_FIELDS,
  writeExtStreamFrames,
} from "./partWatch";
import { TracedGraphRuntime } from "./runtime";
import type { CompiledProgramTape } from "./types";

export { hasGeneratorTaps };

function hasPendingIdleRestCheck(part: ManagedPart): boolean {
  const pool = part.events.pool;
  if (part.verifyAtRest && !part.allVoicesChecked) {
    for (let i = 0; i < part.stacks.length; i++) {
      const voice = part.stacks[i];
      if (!voice.idleChecked && pool[voice.slot].state === "idle") return true;
    }
  }
  if (part.isPad && part.family.sleep && !part.trackIdleChecked) {
    return pool.every((v) => v.state === "idle");
  }
  return false;
}

function sameWatchedPorts(
  a: ReadonlyArray<{ key: string; poly: boolean }> | undefined,
  b: ReadonlyArray<{ key: string; poly: boolean }> | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].key !== b[i].key) return false;
  }
  return true;
}

const MAX_BLOCK = 128;

export interface PartTapLike {
  readonly key?: string;
  sample(): void;
  read(): Record<string, unknown> | null;
}

export interface PartVisualsLike {
  readonly watchedPorts?: ReadonlyArray<{ key: string; poly: boolean }>;
  sample(): void;
  sampleWatchBlock?(watchView: Float64Array, wStride: number, frames: number): boolean;
  read(monitor?: Engine): Record<string, unknown>;
}

export interface ManagedPart {
  track: Session;
  bound: { nodes: ModuleNode[]; mods: Mapping[]; lanes: Lane[][] };
  laneKey: string;
  stacks: Engine[];
  events: Events;
  family: {
    stacks: Engine[];
    poly: ReturnType<typeof resolve>;
    nodes: Array<ModuleNode | undefined>;
    inputs: Map<string, string>;
    outputs: Record<string, string>;
    size: number;
    l: number;
    r: number;
    output: { l: number; r: number };
    speaker: boolean;
    global?: Record<string, Signal>;
    transport?: Record<string, unknown>;
    sleep: boolean;
    clock: number;
    pair?: StereoPair;
  };
  program: Array<() => void>;
  pads: KitRowSlot[];
  a: number;
  b: number;
  peak: number;
  prev: number;
  isPad: boolean;
  verifyAtRest: boolean;
  allVoicesChecked?: boolean;
  trackIdleChecked?: boolean;
  canTrackSleep?: boolean;
  everActive?: boolean;
  trackQuiet?: number;
  quietFrames: number;
  sharedQuietFrames: number;
  amp: number;
  signature?: string;
  score?: string;
  tap?: PartTapLike | null;
  visuals?: PartVisualsLike | null;
  dsp: PartDspController;
}

export interface StepBlockTiming {
  readonly mode: number;
  readonly frames: number;
  readonly length: number;
  readonly delta: number;
  readonly phaseBuf: Float64Array;
  readonly localBuf: Float64Array;
  readonly wallBuf: Float64Array;
  readonly drBuf: Float64Array;
  readonly padFiredMask?: Uint32Array;
  readonly hostIn: FrameHostInputs;
  readonly onMainMonitor?: (voice: Engine) => void;
}

export class PartDspController {
  readonly runtime: TracedGraphRuntime;
  tape!: CompiledProgramTape;
  tailKeys: string[] = [];
  instoutStereo: boolean | null = null;
  readonly blockL = new Float64Array(MAX_BLOCK);
  readonly blockR = new Float64Array(MAX_BLOCK);
  readonly leadSnap = new Float64Array(MAX_BLOCK * 4);
  private readonly clipPhaseBuf = new Float64Array(MAX_BLOCK);
  private readonly idleMasks = new Uint32Array(MAX_BLOCK);
  private readonly drScratch: [number, number, number] = [9, 9, 9];
  private voiceSnap = new Float64Array(MAX_BLOCK * 4 * VOICE_SNAP_FIELDS);
  private extPlans: Array<CompiledExtPlan | null> = [null, null];
  private activeExtMode = -1;
  private watchPlan: CompiledWatchPlan | null = null;
  private watchNeedTail = false;
  private watchTapKey: string | undefined = undefined;
  private watchVisPorts: ReadonlyArray<{ key: string; poly: boolean }> | undefined = undefined;
  private endSyncPlan: CompiledEndSyncPlan | null = null;
  private prevIdleMask = 0;
  private staticKeepRegs = new Set<number>();

  constructor(sr: number) {
    this.runtime = new TracedGraphRuntime(sr);
  }

  configureAfterCompile(
    tape: CompiledProgramTape,
    tailKeys: string[],
    instoutStereo: boolean | null,
    lanes: number
  ): void {
    this.tape = tape;
    this.tailKeys = tailKeys;
    this.instoutStereo = instoutStereo;
    const needed = MAX_BLOCK * Math.max(1, lanes) * VOICE_SNAP_FIELDS;
    if (this.voiceSnap.length < needed) this.voiceSnap = new Float64Array(needed);
    this.extPlans = [null, null];
    this.activeExtMode = -1;
    this.watchPlan = null;
    this.watchNeedTail = false;
    this.watchTapKey = undefined;
    this.watchVisPorts = undefined;
    this.endSyncPlan = null;
    this.prevIdleMask = 0;
    this.staticKeepRegs = new Set<number>();
    for (const k of ["note.__left", "note.__right", "note.__detune", "note.__seed"]) {
      const info = tape.signalRegs.get(k);
      if (info?.poly) this.staticKeepRegs.add(info.reg);
    }
  }

  invalidateLanes(): void {
    this.extPlans = [null, null];
    this.activeExtMode = -1;
    this.endSyncPlan = null;
  }

  getExtPlan(part: ManagedPart, mode: number): CompiledExtPlan {
    const m = mode ? 1 : 0;
    let plan = this.extPlans[m];
    if (!plan) {
      plan = buildExtStreamPlan(
        this.tape,
        part.track,
        part.stacks.length,
        m,
        Boolean(part.family.global)
      );
      this.extPlans[m] = plan;
    }
    if (this.activeExtMode !== m && this.runtime.peekKernel()) {
      installExtPlan(this.runtime, this.tape, part.track, plan);
      this.activeExtMode = m;
    }
    return plan;
  }

  private ensureWatchPlan(
    kernel: DspKernelHandle,
    part: ManagedPart,
    needTail: boolean
  ): CompiledWatchPlan {
    const tapKey = part.tap?.key;
    const visPorts = part.visuals?.watchedPorts;
    if (
      this.watchPlan &&
      this.watchNeedTail === needTail &&
      this.watchTapKey === tapKey &&
      sameWatchedPorts(visPorts, this.watchVisPorts)
    ) {
      return this.watchPlan;
    }
    this.watchPlan = buildWatchStreamPlan(
      this.tape,
      part.stacks,
      part.family.outputs,
      part.family.poly,
      this.tailKeys,
      needTail,
      tapKey,
      visPorts
    );
    this.watchNeedTail = needTail;
    this.watchTapKey = tapKey;
    this.watchVisPorts = visPorts;
    kernel.configureWatchStream(this.watchPlan.triples, MAX_BLOCK);
    return this.watchPlan;
  }

  private zeroNewlySleepingGroups(kernel: DspKernelHandle, nextMask: number): void {
    const prev = this.prevIdleMask;
    this.prevIdleMask = nextMask;
    const newlyIdle = (~prev & nextMask) >>> 0;
    if (newlyIdle === 0 || this.tape.numV4 === 0) return;
    const lanes = Math.max(1, Math.min(32, this.tape.activeLanes));
    const v4 = kernel.regsV4View();
    for (let lane = 0; lane < lanes; lane++) {
      if (((newlyIdle >>> lane) & 1) === 0) continue;
      const gBase = (lane >> 2) * this.tape.numV4;
      const sub = lane & 3;
      for (let r = 0; r < this.tape.numV4; r++) {
        if (this.staticKeepRegs.has(r)) continue;
        v4[(gBase + r) * 4 + sub] = 0;
      }
    }
  }

  private maxChunkForStateTransitions(part: ManagedPart, remaining: number, edit: boolean): number {
    if (!edit && hasGeneratorTaps(part.track)) return 1;
    if (hasPendingIdleRestCheck(part)) return 1;
    let limit = remaining;
    for (const v of part.events.pool) {
      if (v.state === "release") {
        limit = Math.min(limit, Math.max(1, part.quietFrames - v.quiet + 1));
      }
    }
    return limit;
  }

  stepBlock(part: ManagedPart, timing: StepBlockTiming): void {
    let cursor = 0;
    const edit = Boolean(timing.mode || part.track.clip);
    while (cursor < timing.frames) {
      const chunk = this.maxChunkForStateTransitions(part, timing.frames - cursor, edit);
      this.stepSubChunk(part, timing, cursor, chunk, edit);
      cursor += chunk;
    }
  }

  private stepSubChunk(
    part: ManagedPart,
    timing: StepBlockTiming,
    offset: number,
    frames: number,
    edit: boolean
  ): void {
    const baseClock = part.family.clock;
    const scratch = {
      clipPhaseBuf: this.clipPhaseBuf,
      idleMasks: this.idleMasks,
      voiceSnap: this.voiceSnap,
      leadSnap: this.leadSnap,
      drScratch: this.drScratch,
    };
    const { hasReleasing, preferredMon } = evaluateSubChunkVoices(
      part,
      timing,
      scratch,
      offset,
      frames,
      edit
    );

    let subPos = 0;
    while (subPos < frames) {
      const segMask = this.idleMasks[subPos];
      let subEnd = subPos + 1;
      while (subEnd < frames && this.idleMasks[subEnd] === segMask) subEnd++;
      this.executeWasmSegment(
        part,
        timing,
        offset + subPos,
        subPos,
        subEnd - subPos,
        baseClock + subPos,
        edit ? 1 : 0,
        segMask,
        hasReleasing,
        preferredMon
      );
      subPos = subEnd;
    }
  }

  private executeWasmSegment(
    part: ManagedPart,
    timing: StepBlockTiming,
    blockOffset: number,
    snapOffset: number,
    segFrames: number,
    baseClock: number,
    editFlag: number,
    segMask: number,
    needTail: boolean,
    preferredMon?: Engine
  ): void {
    const kernel = this.runtime.ensureKernel();
    const extPlan = this.getExtPlan(part, timing.mode);
    const watchPlan = this.ensureWatchPlan(kernel, part, needTail);
    const syncPlan = this.ensureEndSyncPlan(kernel, part);
    const monVoice = preferredMon ?? (monitorVoice(part) as Engine);
    const monLane = Math.max(0, part.stacks.indexOf(monVoice));
    kernel.setActiveLanes(part.stacks.length, monLane);
    this.zeroNewlySleepingGroups(kernel, segMask);
    kernel.setLaneIdleMask(segMask);

    const slicedHostIn = sliceFrameHostInputs(
      timing.hostIn,
      blockOffset,
      segFrames,
      this.clipPhaseBuf.subarray(snapOffset, snapOffset + segFrames),
      baseClock,
      editFlag
    );
    const voiceStride = part.stacks.length * VOICE_SNAP_FIELDS;
    const evalCtx: ExtEvalContext = {
      frames: segFrames,
      mode: timing.mode,
      autoSpan: automationSpanForTrack(part.track, timing.mode),
      hostIn: slicedHostIn,
      stacks: part.stacks,
      globalBank: part.family.global,
      voiceSnap: this.voiceSnap.subarray(
        snapOffset * voiceStride,
        (snapOffset + segFrames) * voiceStride
      ),
      voiceStride,
    };

    writeExtStreamFrames(kernel, extPlan, evalCtx);
    this.runtime.stepFrames(segFrames);
    commitPartSegmentOutputs(
      kernel,
      part,
      this.blockL,
      this.blockR,
      this.instoutStereo,
      evalCtx,
      watchPlan,
      blockOffset,
      segFrames,
      needTail
    );
    syncBlockEndStateWithPlan(kernel, this.tape, part.stacks, syncPlan, monLane);
  }

  private ensureEndSyncPlan(kernel: DspKernelHandle, part: ManagedPart): CompiledEndSyncPlan {
    const p = this.endSyncPlan;
    if (p && p.stacksRef === part.stacks && p.lanes === part.stacks.length) {
      return p;
    }
    const next = buildEndSyncPlan(this.tape, part.stacks, part.family.outputs);
    kernel.configureEndSync(next.endPairs);
    this.endSyncPlan = next;
    return next;
  }
}
