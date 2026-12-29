import type {
  KnobRamp,
  MusicalControl,
  Quantize,
  SwapPayload,
  SwapScope,
  TriggerPayload,
  TriggerQuantize,
} from "../audio/protocol";
import { isConsoleNode } from "../library/multiInstrument";
import { sends } from "../library/sketch";
import { types } from "../modules/modules";
import type { Ensemble } from "./ensemble";
import { setPartKnob } from "./ensemble";
import type { ModuleNode } from "./model";
import { applyMusicalControl, applySwapPayload, applyTriggerPayload } from "./swapApply";
import { clamp } from "./values";

const MAX_BLOCK = 128;
const MAX_PENDING_TRIGGERS = 64;

export type TransportBoundary = "1/16" | "1/8" | "beat" | "bar" | "loop";

const QUANTIZE_RANK: Record<Quantize | TriggerQuantize, number> = {
  immediate: 0,
  "1/16": 1,
  "1/8": 2,
  beat: 3,
  bar: 4,
  loop: 5,
};

interface GainRamp {
  value: number;
  start: number;
  target: number;
  elapsed: number;
  duration: number;
  onComplete?: () => void;
}

interface KnobRampState {
  track: number;
  id: string;
  key: string;
  start: number;
  target: number;
  elapsed: number;
  duration: number;
}

interface PendingSwap {
  payload: SwapPayload;
  phase: "fadeOut" | "waitQuantize" | "fadeIn";
}

function makeGainRamp(initial = 1): GainRamp {
  return { value: initial, start: initial, target: initial, elapsed: 0, duration: 0 };
}

function startGainRamp(
  ramp: GainRamp,
  target: number,
  durationFrames: number,
  onComplete?: () => void
): void {
  ramp.onComplete = undefined;
  if (durationFrames <= 0 || Math.abs(ramp.value - target) < 1e-9) {
    ramp.value = ramp.start = ramp.target = target;
    ramp.elapsed = ramp.duration = 0;
    onComplete?.();
    return;
  }
  ramp.start = ramp.value;
  ramp.target = target;
  ramp.elapsed = 0;
  ramp.duration = durationFrames;
  ramp.onComplete = onComplete;
}

function fillGainBuffer(ramp: GainRamp, buf: Float64Array, frames: number): boolean {
  if (ramp.duration <= 0) {
    if (ramp.value === 1) return false;
    buf.fill(ramp.value, 0, frames);
    return true;
  }
  let completed = false;
  for (let f = 0; f < frames; f++) {
    ramp.elapsed++;
    if (ramp.elapsed >= ramp.duration) {
      ramp.value = ramp.target;
      ramp.start = ramp.target;
      ramp.elapsed = 0;
      ramp.duration = 0;
      buf.fill(ramp.value, f, frames);
      completed = true;
      break;
    }
    ramp.value = ramp.start + (ramp.target - ramp.start) * (ramp.elapsed / ramp.duration);
    buf[f] = ramp.value;
  }
  if (completed) {
    const cb = ramp.onComplete;
    ramp.onComplete = undefined;
    cb?.();
  }
  return true;
}

function quantizeMatches(target: Quantize | TriggerQuantize, boundary: TransportBoundary): boolean {
  return QUANTIZE_RANK[target] <= QUANTIZE_RANK[boundary];
}

function drainDue<T>(list: T[], matches: (item: T) => boolean): T[] {
  const due: T[] = [];
  let write = 0;
  for (let i = 0; i < list.length; i++) {
    if (matches(list[i])) due.push(list[i]);
    else list[write++] = list[i];
  }
  list.length = write;
  return due;
}

function isIntegerParam(node: ModuleNode | undefined, key: string): boolean {
  if (!node) return false;
  const base = types[node.t];
  if (!base) return false;
  const resolved = typeof base.signature === "function" ? base.signature(node, base) : base;
  const param = resolved?.params?.[key];
  return Boolean(param && param[4] === 1);
}

function setNodeKnobImmediate(
  engine: Ensemble,
  track: number,
  id: string,
  key: string,
  value: number
): void {
  const pos = clamp(value);
  const part = engine.partForNode(track, id);
  if (part) setPartKnob(part, id, key, pos);
  const rootTrack = track === 0 ? engine.g : engine.g?.layers?.[track - 1];
  const node = rootTrack?.nodes?.find((n: ModuleNode) => n.id === id);
  if (node) node.p[key] = pos;
}

function isNewFxBus(engine: Ensemble, scope: SwapScope): boolean {
  if (scope !== "fxA" && scope !== "fxB" && scope !== "fxC") return false;
  return Boolean(engine.g && !sends(engine.g).includes(scope.slice(2)));
}

export class TransitionController {
  readonly master = makeGainRamp(1);
  readonly inst: [GainRamp, GainRamp, GainRamp, GainRamp] = [
    makeGainRamp(1),
    makeGainRamp(1),
    makeGainRamp(1),
    makeGainRamp(1),
  ];
  readonly drums = makeGainRamp(1);
  readonly fx: [GainRamp, GainRamp, GainRamp] = [makeGainRamp(1), makeGainRamp(1), makeGainRamp(1)];

  readonly masterBuf = new Float64Array(MAX_BLOCK);
  readonly instBufs: [Float64Array, Float64Array, Float64Array, Float64Array] = [
    new Float64Array(MAX_BLOCK),
    new Float64Array(MAX_BLOCK),
    new Float64Array(MAX_BLOCK),
    new Float64Array(MAX_BLOCK),
  ];
  readonly drumsBuf = new Float64Array(MAX_BLOCK);
  readonly fxBufs: [Float64Array, Float64Array, Float64Array] = [
    new Float64Array(MAX_BLOCK),
    new Float64Array(MAX_BLOCK),
    new Float64Array(MAX_BLOCK),
  ];

  masterActive = false;
  readonly instActive = [false, false, false, false];
  drumsActive = false;
  fxAnyActive = false;

  onStopped?: () => void;

  private readonly knobRamps = new Map<string, KnobRampState>();
  private readonly pendingMusical: MusicalControl[] = [];
  private readonly pendingTriggers: TriggerPayload[] = [];
  private readonly pendingSwaps = new Map<SwapScope, PendingSwap>();
  private stopPending = false;

  constructor(private readonly sr: number) {}

  private rampForScope(scope: SwapScope): GainRamp {
    if (scope === "project" || scope === "sequence") return this.master;
    if (scope === "drums") return this.drums;
    if (scope === "fxA") return this.fx[0];
    if (scope === "fxB") return this.fx[1];
    if (scope === "fxC") return this.fx[2];
    const idx = Number(scope.slice(4));
    return this.inst[idx] ?? this.master;
  }

  hasPendingQuantized(): boolean {
    if (this.pendingMusical.length > 0 || this.pendingTriggers.length > 0) return true;
    for (const swap of this.pendingSwaps.values()) {
      if (swap.phase === "waitQuantize") return true;
    }
    return false;
  }

  startPlay(engine: Ensemble, fadeSec = 0): void {
    const wasStopped = !engine.running;
    this.stopPending = false;
    this.master.onComplete = undefined;
    engine.running = true;
    const frames = Math.max(0, Math.round(fadeSec * this.sr));
    if (frames > 0) {
      if (wasStopped && this.master.value >= 1 - 1e-6) this.master.value = 0;
      startGainRamp(this.master, 1, frames);
    } else if (!this.pendingSwaps.has("project") && !this.pendingSwaps.has("sequence")) {
      startGainRamp(this.master, 1, 0);
    }
  }

  startStop(engine: Ensemble, fadeSec = 0, reset = false): void {
    const frames = Math.max(0, Math.round(fadeSec * this.sr));
    if (frames > 0 && engine.running) {
      this.stopPending = true;
      startGainRamp(this.master, 0, frames, () => {
        if (!this.stopPending) return;
        this.stopPending = false;
        this.pendingTriggers.length = 0;
        engine.running = false;
        startGainRamp(this.master, 1, 0);
        this.onStopped?.();
      });
      return;
    }
    this.stopPending = false;
    this.pendingTriggers.length = 0;
    startGainRamp(this.master, 1, 0);
    engine.running = false;
    if (reset) {
      this.pendingMusical.length = 0;
      this.pendingSwaps.clear();
      this.knobRamps.clear();
    }
  }

  queueRamps(engine: Ensemble, ramps: readonly KnobRamp[]): void {
    for (const [track, id, key, targetRaw, durationSec] of ramps) {
      const target = clamp(targetRaw);
      const rampKey = `${track}:${id}.${key}`;
      const part = engine.partForNode(track, id);
      const node = part?.track.nodes.find((n: ModuleNode) => n.id === id);
      const duration = Math.max(0, Math.round(durationSec * this.sr));
      if (!engine.running || duration <= 0 || isIntegerParam(node, key)) {
        this.knobRamps.delete(rampKey);
        setNodeKnobImmediate(engine, track, id, key, target);
        continue;
      }
      const current = node?.p?.[key] ?? target;
      if (Math.abs(current - target) < 1e-9) {
        this.knobRamps.delete(rampKey);
        continue;
      }
      this.knobRamps.set(rampKey, { track, id, key, start: current, target, elapsed: 0, duration });
    }
  }

  queueMusical(engine: Ensemble, controls: readonly MusicalControl[]): void {
    for (const ctrl of controls) {
      if (!engine.running || (ctrl.quantize ?? "immediate") === "immediate") {
        applyMusicalControl(engine, ctrl);
        continue;
      }
      const existing = this.pendingMusical.findIndex(
        (item) => item.kind === ctrl.kind && item.instrument === ctrl.instrument
      );
      if (existing >= 0) this.pendingMusical[existing] = ctrl;
      else this.pendingMusical.push(ctrl);
    }
  }

  queueTriggers(engine: Ensemble, triggers: readonly TriggerPayload[]): void {
    for (const trigger of triggers) {
      if (trigger.quantize === "immediate") {
        applyTriggerPayload(engine, trigger);
        continue;
      }
      if (!engine.running) continue;
      if (this.pendingTriggers.length >= MAX_PENDING_TRIGGERS) this.pendingTriggers.shift();
      this.pendingTriggers.push(trigger);
    }
  }

  private queueNewFxSwap(
    engine: Ensemble,
    payload: SwapPayload,
    ramp: GainRamp,
    halfFrames: number
  ): void {
    const scope = payload.scope;
    ramp.value = 0;
    if (payload.quantize === "immediate") {
      this.commitSwap(engine, payload);
      this.pendingSwaps.set(scope, { payload, phase: "fadeIn" });
      startGainRamp(ramp, 1, halfFrames, () => this.pendingSwaps.delete(scope));
    } else {
      this.pendingSwaps.set(scope, { payload, phase: "waitQuantize" });
    }
  }

  queueSwap(engine: Ensemble, payload: SwapPayload): void {
    const scope = payload.scope;
    const ramp = this.rampForScope(scope);
    const halfFrames = Math.round(Math.max(0, Math.round(payload.fade * this.sr)) / 2);

    if (!engine.running || (halfFrames <= 0 && payload.quantize === "immediate")) {
      this.pendingSwaps.delete(scope);
      this.commitSwap(engine, payload);
      startGainRamp(ramp, 1, 0);
      return;
    }
    if (halfFrames <= 0) {
      this.pendingSwaps.set(scope, { payload, phase: "waitQuantize" });
      return;
    }
    if (isNewFxBus(engine, scope)) {
      this.queueNewFxSwap(engine, payload, ramp, halfFrames);
      return;
    }

    const entry: PendingSwap = { payload, phase: "fadeOut" };
    this.pendingSwaps.set(scope, entry);
    startGainRamp(ramp, 0, Math.round(halfFrames * ramp.value), () => {
      if (this.pendingSwaps.get(scope) !== entry) return;
      if (entry.payload.quantize === "immediate") {
        this.finishSwapAndFadeIn(engine, scope, entry, halfFrames);
      } else {
        entry.phase = "waitQuantize";
      }
    });
  }

  private finishSwapAndFadeIn(
    engine: Ensemble,
    scope: SwapScope,
    entry: PendingSwap,
    fadeInFrames: number
  ): void {
    const ramp = this.rampForScope(scope);
    this.commitSwap(engine, entry.payload);
    if (fadeInFrames <= 0) {
      this.pendingSwaps.delete(scope);
      startGainRamp(ramp, 1, 0);
      return;
    }
    entry.phase = "fadeIn";
    startGainRamp(ramp, 1, fadeInFrames, () => {
      if (this.pendingSwaps.get(scope) === entry) this.pendingSwaps.delete(scope);
    });
  }

  private clearStaleConsoleRamps(engine: Ensemble): void {
    const validIds = new Set(engine.g?.nodes.map((n) => n.id) ?? []);
    for (const [k, r] of this.knobRamps) {
      if (r.track === 0 && !validIds.has(r.id)) this.knobRamps.delete(k);
    }
  }

  private clearSlotRamps(engine: Ensemble, slot: number): void {
    const nodes = engine.g?.nodes ?? [];
    for (const [k, r] of this.knobRamps) {
      if (r.track !== slot) continue;
      const existing = slot === 0 ? nodes.find((n) => n.id === r.id) : undefined;
      if (existing && isConsoleNode(existing)) continue;
      this.knobRamps.delete(k);
    }
  }

  private clearRamps(engine: Ensemble, filter: "all" | { slot: number } | "staleConsole"): void {
    if (filter === "all") this.knobRamps.clear();
    else if (filter === "staleConsole") this.clearStaleConsoleRamps(engine);
    else this.clearSlotRamps(engine, filter.slot);
  }

  private commitSwap(engine: Ensemble, payload: SwapPayload): void {
    applySwapPayload(engine, payload, (filter) => this.clearRamps(engine, filter));
  }

  onBoundary(engine: Ensemble, boundary: TransportBoundary): void {
    const dueMusical = drainDue(this.pendingMusical, (c) =>
      quantizeMatches(c.quantize ?? "immediate", boundary)
    );
    for (const ctrl of dueMusical) applyMusicalControl(engine, ctrl);
    for (const [scope, entry] of [...this.pendingSwaps.entries()]) {
      if (entry.phase !== "waitQuantize" || !quantizeMatches(entry.payload.quantize, boundary)) {
        continue;
      }
      const halfFrames = Math.round(Math.max(0, entry.payload.fade * this.sr) / 2);
      this.finishSwapAndFadeIn(engine, scope, entry, halfFrames);
    }
    const dueTriggers = drainDue(this.pendingTriggers, (t) =>
      quantizeMatches(t.quantize, boundary)
    );
    for (const trig of dueTriggers) applyTriggerPayload(engine, trig);
  }

  private advanceKnobRamps(engine: Ensemble, frames: number): void {
    for (const [key, ramp] of [...this.knobRamps.entries()]) {
      ramp.elapsed += frames;
      if (ramp.elapsed >= ramp.duration) {
        setNodeKnobImmediate(engine, ramp.track, ramp.id, ramp.key, ramp.target);
        this.knobRamps.delete(key);
      } else {
        const next = ramp.start + (ramp.target - ramp.start) * (ramp.elapsed / ramp.duration);
        setNodeKnobImmediate(engine, ramp.track, ramp.id, ramp.key, next);
      }
    }
  }

  stepBlock(engine: Ensemble, frames: number): void {
    if (this.knobRamps.size > 0) this.advanceKnobRamps(engine, frames);
    this.masterActive = fillGainBuffer(this.master, this.masterBuf, frames);
    for (let i = 0; i < 4; i++) {
      this.instActive[i] = fillGainBuffer(this.inst[i], this.instBufs[i], frames);
    }
    this.drumsActive = fillGainBuffer(this.drums, this.drumsBuf, frames);
    let anyFx = false;
    for (let i = 0; i < 3; i++) {
      if (fillGainBuffer(this.fx[i], this.fxBufs[i], frames)) anyFx = true;
      else this.fxBufs[i].fill(1, 0, frames);
    }
    this.fxAnyActive = anyFx;
  }
}
