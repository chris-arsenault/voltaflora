// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- Include the ambient Vite worklet query in consuming projects.
/// <reference path="./worklet.d.ts" />

import type { LivePanelFeed } from "../components/panelCanvas";
import type { Session } from "../engine/model";
import { loadBanks } from "../samples/sampleBanks";
import processorUrl from "./processor?audio-worklet";
import type { Control, Focus } from "./protocol";
import { SPECTRUM_SIZE } from "./spectrum";
import { Publisher } from "./updates";
import { preloadWasmKernel } from "./wasmLoader";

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
  onClaimPlayback?: () => void;
  sampleBaseUrl?: string;
  onStatusChange?: (running: boolean, error: string | null) => void;
}

export class WorkletRackSession {
  readonly publisher = new Publisher();
  telemetry: WorkletTelemetry = emptyTelemetry();
  running = false;
  banksLoading = false;

  private session: Session;
  private readonly options: WorkletRackOptions;
  private ctx: AudioContext | null = null;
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
    const ctx = new AudioContext();
    this.ctx = ctx;
    const [wasmModule] = await Promise.all([
      preloadWasmKernel(),
      ctx.audioWorklet.addModule(processorUrl),
    ]);
    if (this.disposed) throw new Error("Rack session was unmounted.");
    const work = new AudioWorkletNode(ctx, "voltaflora", {
      outputChannelCount: [2],
      processorOptions: { wasmModule, audioOnly: this.options.audioOnly },
    });
    this.work = work;
    work.connect(ctx.destination);
    work.addEventListener("processorerror", this.handleProcessorFault);
    if (!this.options.audioOnly) {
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

  async play(reset = false): Promise<void> {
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
      this.publisher.send(work, this.session);
      this.running = true;
      work.port.postMessage({ mode: 0, run: true, reset });
      this.notify(null);
    } catch (err: unknown) {
      if (request !== this.playRequest) return;
      this.running = false;
      releasePlaybackSlot(this.stopFromMutex);
      const message = err instanceof Error ? err.message : "Could not start Web Audio.";
      this.notify(message);
      if (this.options.audioOnly) throw err;
    }
  }

  stop(reset = false): void {
    this.playRequest++;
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
      this.ctx = null;
      void closing.close().catch(() => undefined);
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
