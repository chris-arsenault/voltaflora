// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- Include the ambient Vite worklet query in consuming projects.
/// <reference path="./worklet.d.ts" />

import type { LivePanelFeed } from "../components/panelCanvas";
import type { Session } from "../engine/model";
import { loadBanks } from "../samples/sampleBanks";
import processorUrl from "./processor?audio-worklet";
import type {
  Control,
  Focus,
  KnobRamp,
  MusicalControl,
  SwapPayload,
  TriggerPayload,
} from "./protocol";
import { SPECTRUM_SIZE } from "./spectrum";
import { Publisher } from "./updates";
import { preloadWasmKernel } from "./wasmLoader";

const loadedWorkletContexts = new WeakMap<AudioContext, Promise<void>>();

function ensureProcessorModule(ctx: AudioContext): Promise<void> {
  let pending = loadedWorkletContexts.get(ctx);
  if (!pending) {
    pending = Promise.resolve(ctx.audioWorklet.addModule(processorUrl)).catch((err: unknown) => {
      loadedWorkletContexts.delete(ctx);
      throw err;
    });
    loadedWorkletContexts.set(ctx, pending);
  }
  return pending;
}

export interface WorkletDisplaySummary {
  panels?: Record<string, LivePanelFeed>;
  baselines?: Record<string, number>;
  live?: boolean;
  mode?: number;
  preview?: boolean;
  peak?: number;
  rackPeak?: number;
  cpu?: number;
  leadTrigger?: boolean;
  heldTriggers?: boolean[];
}

export interface WorkletTelemetry {
  phase: number;
  signals: Record<string, number>;
  traces: Record<string, unknown>;
  effective: Record<string, number>;
  phases: Record<string, unknown>;
  elapsed: number;
  peaks: number[];
  perVoice: Array<Record<string, number>>;
  meters: Record<string, number>;
  liveHeads: Record<string, number[]>;
  liveFocus: Focus;
  modActivity: Record<string, number>;
  display: WorkletDisplaySummary;
}

export function emptyTelemetry(): WorkletTelemetry {
  return {
    phase: 0,
    signals: {},
    traces: {},
    effective: {},
    phases: {},
    elapsed: 0,
    peaks: [],
    perVoice: [],
    meters: {},
    liveHeads: {},
    liveFocus: null,
    modActivity: {},
    display: {},
  };
}

function numOrZero(v: unknown): number {
  return typeof v === "number" ? v : 0;
}

function recOrEmpty<T>(v: unknown): Record<string, T> {
  return (v as Record<string, T> | undefined) ?? {};
}

function arrOrEmpty<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function unpackTelemetry(raw: unknown): WorkletTelemetry | null {
  if (!Array.isArray(raw)) return null;
  return {
    phase: numOrZero(raw[0]),
    signals: recOrEmpty<number>(raw[1]),
    traces: recOrEmpty<unknown>(raw[2]),
    effective: recOrEmpty<number>(raw[3]),
    phases: recOrEmpty<unknown>(raw[4]),
    elapsed: numOrZero(raw[5]),
    peaks: arrOrEmpty<number>(raw[6]),
    perVoice: arrOrEmpty<Record<string, number>>(raw[7]),
    meters: recOrEmpty<number>(raw[8]),
    liveHeads: recOrEmpty<number[]>(raw[9]),
    liveFocus: (raw[10] as Focus | undefined) ?? null,
    modActivity: recOrEmpty<number>(raw[12]),
    display: (raw[13] as WorkletDisplaySummary | undefined) ?? {},
  };
}

let activeStopCallback: (() => void) | null = null;

function claimPlaybackSlot(stopSelf: () => void, beforePlay?: () => void): void {
  beforePlay?.();
  if (activeStopCallback && activeStopCallback !== stopSelf) {
    activeStopCallback();
  }
  activeStopCallback = stopSelf;
}

function releasePlaybackSlot(stopSelf: () => void): void {
  if (activeStopCallback === stopSelf) {
    activeStopCallback = null;
  }
}

export interface WorkletRackOptions {
  audioOnly?: boolean;
  context?: AudioContext;
  destination?: AudioNode;
  onClaimPlayback?: () => void;
  sampleBaseUrl?: string;
  onStatusChange?: (running: boolean, error: string | null) => void;
  onBar?: (bar: number) => void;
  onBeat?: (beat: number, bar: number) => void;
}

export class WorkletRackSession {
  readonly publisher = new Publisher();
  telemetry: WorkletTelemetry = emptyTelemetry();
  running = false;
  banksLoading = false;

  private session: Session;
  private readonly options: WorkletRackOptions;
  private ctx: AudioContext | null = null;
  private ownsContext = true;
  private work: AudioWorkletNode | null = null;
  private analyser: AnalyserNode | null = null;
  private spectrumAnalyser: AnalyserNode | null = null;
  private bootPromise: Promise<AudioWorkletNode> | null = null;
  private displayedIds: string[] = [];
  private requestKey = "";
  private disposed = false;
  private playRequest = 0;
  private readonly stopFromMutex = () => this.stop(false);

  constructor(initialSession: Session, options: WorkletRackOptions = {}) {
    this.session = initialSession;
    this.options = options;
  }

  private notify(error: string | null = null): void {
    this.options.onStatusChange?.(this.running, error);
  }

  private pushDisplaySubscription(): void {
    if (!this.work) return;
    const desired = { ids: [...this.displayedIds].sort(), probe: null };
    const key = JSON.stringify(desired);
    if (key === this.requestKey) return;
    this.requestKey = key;
    this.work.port.postMessage({ display: desired });
  }

  private async refreshBanks(work: AudioWorkletNode): Promise<void> {
    this.banksLoading = true;
    try {
      await loadBanks(this.session, work, { sampleBaseUrl: this.options.sampleBaseUrl });
    } finally {
      this.banksLoading = false;
    }
  }

  private handleProcessorFault = (): void => {
    this.running = false;
    releasePlaybackSlot(this.stopFromMutex);
    this.teardownNodes();
    this.notify("Audio processor stopped unexpectedly.");
  };

  private async ensureWorklet(): Promise<AudioWorkletNode> {
    if (!this.bootPromise) {
      this.bootPromise = this.bootWorklet().catch((err: unknown) => {
        this.teardownNodes();
        throw err;
      });
    }
    return this.bootPromise;
  }

  private async bootWorklet(): Promise<AudioWorkletNode> {
    // Construct the context during the host's user gesture, before any await.
    const ctx = this.options.context ?? new AudioContext();
    this.ownsContext = !this.options.context;
    this.ctx = ctx;
    const [wasmModule] = await Promise.all([preloadWasmKernel(), ensureProcessorModule(ctx)]);
    if (this.disposed) throw new Error("Rack session was unmounted.");
    const work = new AudioWorkletNode(ctx, "voltaflora", {
      outputChannelCount: [2],
      processorOptions: {
        wasmModule,
        audioOnly: this.options.audioOnly,
        reportBars: Boolean(this.options.onBar),
        reportBeats: Boolean(this.options.onBeat),
      },
    });
    this.work = work;
    work.connect(this.options.destination ?? ctx.destination);
    work.addEventListener("processorerror", this.handleProcessorFault);
    if (this.options.audioOnly) {
      work.port.onmessage = (event: MessageEvent<unknown>) => {
        const msg = event.data as {
          bar?: number;
          beat?: number;
          beatBar?: number;
          stopped?: boolean;
        } | null;
        if (!msg || typeof msg !== "object") return;
        if (msg.stopped) {
          this.running = false;
          this.notify(null);
        }
        if (typeof msg.bar === "number") {
          this.options.onBar?.(msg.bar);
        }
        if (typeof msg.beat === "number") {
          this.options.onBeat?.(msg.beat, msg.beatBar ?? 1);
        }
      };
    } else {
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      work.connect(this.analyser);
      work.port.onmessage = (event: MessageEvent<unknown>) => {
        const next = unpackTelemetry(event.data);
        if (next) this.telemetry = next;
      };
      this.requestKey = "";
      this.pushDisplaySubscription();
    }
    this.publisher.send(work, this.session);
    await this.refreshBanks(work);
    return work;
  }

  setSession(nextSession: Session): void {
    this.session = nextSession;
    if (!this.work) return;
    this.publisher.send(this.work, nextSession);
    void this.refreshBanks(this.work).catch(() => undefined);
  }

  setKnob(nodeId: string, paramKey: string, normValue: number, focus: Focus = null): void {
    if (!this.work) return;
    this.publisher.knob(this.work, nodeId, paramKey, normValue, focus);
  }

  setControls(changes: Control[]): void {
    if (this.work && this.running) this.publisher.controls(this.work, changes);
  }

  setRamps(ramps: KnobRamp[]): void {
    if (this.work && this.running) this.publisher.ramps(this.work, ramps);
  }

  sendMusical(controls: MusicalControl[]): void {
    if (this.work && controls.length) {
      this.work.port.postMessage({ musical: controls });
    }
  }

  sendTriggers(triggers: TriggerPayload[]): void {
    if (this.work && triggers.length) {
      this.work.port.postMessage({ triggers });
    }
  }

  sendSwap(payload: SwapPayload, nextSession: Session): void {
    this.session = nextSession;
    if (!this.work) return;
    const programs = this.publisher.compileDelta(this.work, nextSession);
    this.work.port.postMessage({
      swap: Object.keys(programs).length ? { ...payload, programs } : payload,
    });
    void this.refreshBanks(this.work).catch(() => undefined);
  }

  setDisplayedIds(ids: readonly string[]): void {
    this.displayedIds = [...new Set(ids)];
    this.pushDisplaySubscription();
  }

  private async resumeContext(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || ctx.state === "running") return;
    await Promise.race([ctx.resume(), new Promise((resolve) => setTimeout(resolve, 500))]);
    if (this.options.audioOnly && this.ctx?.state !== "running")
      throw Error("Start sound from a user gesture.");
  }

  private handlePlayError(err: unknown): void {
    this.running = false;
    releasePlaybackSlot(this.stopFromMutex);
    const message = err instanceof Error ? err.message : "Could not start Web Audio.";
    this.notify(message);
    if (this.options.audioOnly) throw err;
  }

  private startPlayback(
    work: AudioWorkletNode,
    reset: boolean,
    fade: number,
    beforeStart?: () => void
  ): void {
    this.publisher.send(work, this.session);
    beforeStart?.();
    this.running = true;
    const msg = fade > 0 ? { mode: 0, run: true, reset, fade } : { mode: 0, run: true, reset };
    work.port.postMessage(msg);
    this.notify(null);
  }

  async play(reset = false, fade = 0, beforeStart?: () => void): Promise<void> {
    if (this.disposed) return;
    const request = ++this.playRequest;
    if (!this.options.audioOnly) {
      claimPlaybackSlot(this.stopFromMutex, this.options.onClaimPlayback);
    }
    try {
      const work = await this.ensureWorklet();
      if (request !== this.playRequest) return;
      await this.resumeContext();
      if (request !== this.playRequest) return;
      this.startPlayback(work, reset, fade, beforeStart);
    } catch (err: unknown) {
      if (request !== this.playRequest) return;
      this.handlePlayError(err);
    }
  }

  stop(reset = false, fade = 0): void {
    this.playRequest++;
    if (fade > 0 && this.running && this.work) {
      this.work.port.postMessage({ mode: 0, run: false, reset, fade });
      return;
    }
    const wasRunning = this.running;
    this.running = false;
    releasePlaybackSlot(this.stopFromMutex);
    if (this.work) {
      this.work.port.postMessage({ mode: 0, run: false, reset });
    }
    if (reset) {
      this.telemetry = emptyTelemetry();
    }
    if (wasRunning || reset) {
      this.notify(null);
    }
  }

  readTimeDomain(target: Float32Array<ArrayBuffer>): boolean {
    if (!this.running || !this.analyser) return false;
    this.analyser.getFloatTimeDomainData(target);
    return true;
  }

  get sampleRate(): number | undefined {
    return this.ctx?.sampleRate;
  }

  readSpectrumSamples(target: Float32Array<ArrayBuffer>): number | null {
    if (!this.running || !this.work || !this.ctx) return null;
    if (!this.spectrumAnalyser) {
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = SPECTRUM_SIZE;
      this.work.connect(analyser);
      this.spectrumAnalyser = analyser;
    }
    this.spectrumAnalyser.getFloatTimeDomainData(target);
    return this.ctx.sampleRate;
  }

  private teardownNodes(): void {
    this.bootPromise = null;
    if (this.work) {
      this.work.removeEventListener("processorerror", this.handleProcessorFault);
      this.work.port.onmessage = null;
      try {
        this.work.disconnect();
      } catch {
        // Ignore already-disconnected node during teardown.
      }
      this.work = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // Ignore already-disconnected analyser.
      }
      this.analyser = null;
    }
    this.spectrumAnalyser = null;
    if (this.ctx) {
      const closing = this.ctx;
      const owns = this.ownsContext;
      this.ctx = null;
      if (owns) void closing.close().catch(() => undefined);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.playRequest++;
    if (this.work) {
      this.work.port.postMessage({ mode: 0, run: false, reset: false });
    }
    this.running = false;
    releasePlaybackSlot(this.stopFromMutex);
    this.teardownNodes();
  }
}
