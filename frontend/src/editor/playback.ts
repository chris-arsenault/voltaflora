import { Publisher } from "../audio/updates";
import { studioState } from "./state";
import processorUrl from "../audio/processor?audio-worklet";
import { refreshCable } from "./connections";
import { requestDisplay } from "./samplePanel";
import { sync } from "./history";
import { loadBanks } from "../samples/sampleBanks";
import { transport } from "./transport";
import { toast } from "./dom";
import { sequence } from "../views/patternStrip";
import { composer } from "./scratchpad";
import { clampActiveInstrument } from "./selection";
import { healthMonitor, reportProcessorCrash, reportSuspendedContext } from "./audioHealth";
import { ensureWasmReadySyncOrPreload, preloadWasmKernel } from "../audio/wasmLoader";

ensureWasmReadySyncOrPreload();

export const publisher = new Publisher();

type WorkletTickListener = (work: AudioWorkletNode, phase: number, bar: number) => void;
type PlayStateListener = (running: boolean, reset: boolean) => void;
const tickListeners = new Set<WorkletTickListener>();
const playStateListeners = new Set<PlayStateListener>();

export function onWorkletTick(fn: WorkletTickListener): () => void {
  tickListeners.add(fn);
  return () => tickListeners.delete(fn);
}

export function onPlayStateChange(fn: PlayStateListener): () => void {
  playStateListeners.add(fn);
  return () => playStateListeners.delete(fn);
}

function notifyWorkletTicks(): void {
  if (!studioState.run || !studioState.work || studioState.mode !== 0) return;
  for (const fn of tickListeners) fn(studioState.work, studioState.phase, studioState.elapsed);
}

export async function ensureAudio() {
  if (!studioState.audioReady)
    studioState.audioReady = (async () => {
      const wasmModule = await preloadWasmKernel();
      studioState.ctx = new AudioContext();
      await studioState.ctx.audioWorklet.addModule(processorUrl);
      studioState.work = new AudioWorkletNode(studioState.ctx, "voltaflora", {
        outputChannelCount: [2],
        processorOptions: { wasmModule },
      });
      healthMonitor.clearFault("processorerror");
      studioState.work.addEventListener("processorerror", () => {
        studioState.run = false;
        studioState.audioReady = null;
        studioState.work = undefined;
        const failedCtx = studioState.ctx;
        studioState.ctx = undefined;
        void failedCtx?.close().catch(() => {});
        reportProcessorCrash();
        for (const fn of playStateListeners) fn(false, true);
        transport();
      });
      studioState.work.connect(studioState.ctx.destination);
      studioState.work.port.onmessage = (e) => {
        [
          studioState.phase,
          studioState.signals,
          studioState.traces,
          studioState.effective,
          studioState.phases = {},
          studioState.elapsed = 0,
          studioState.peaks = [],
          studioState.perVoice = [],
          studioState.meters = {},
          studioState.liveHeads = {},
          studioState.liveFocus,
        ] = e.data;
        studioState.display = e.data[13] || {};
        studioState.modActivity = e.data[12] || {};
        if (studioState.cableWatch) refreshCable(e.data[11]);
        notifyWorkletTicks();
      };
      studioState.requestKey = "";
      requestDisplay();
      if (studioState.cableWatch)
        studioState.work.port.postMessage({ tap: studioState.cableWatch.tap });
      sync();
    })().catch((err) => {
      studioState.audioReady = null;
      studioState.ctx = undefined;
      studioState.work = undefined;
      throw err;
    });
  await studioState.audioReady;
  await Promise.race([
    studioState.ctx!.resume().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 150)),
  ]);
  if (!studioState.work) throw Error("Audio processor crashed");
  await loadBanks(studioState.g, studioState.work);
  return studioState.work;
}

export async function play(reset = false) {
  ++studioState.previewSerial;
  try {
    await ensureAudio();
    if (studioState.run && studioState.ctx && studioState.ctx.state !== "running") {
      reportSuspendedContext(studioState.ctx.state);
    } else if (studioState.ctx?.state === "running") {
      healthMonitor.clearFault("suspended");
    }
    studioState.work!.port.postMessage({ mode: studioState.mode, run: studioState.run, reset });
    for (const fn of playStateListeners) fn(studioState.run, reset);
    transport();
  } catch (e: any) {
    studioState.run = false;
    toast(e.message);
    transport();
  }
}

export async function previewPitch(pitch: number, velocity: number, force: any) {
  if (studioState.run && !force) return;
  const serial = ++studioState.previewSerial;
  try {
    await ensureAudio();
    if (serial === studioState.previewSerial)
      studioState.work!.port.postMessage({
        preview: { pitch, velocity, instrument: clampActiveInstrument() },
      });
  } catch (e: any) {
    toast(e.message);
  }
}

export async function seekClip(pos: any) {
  if (studioState.mode) return toast("Turn off the scratchpad to seek the main loop.");
  try {
    await ensureAudio();
    const bars = Math.min(studioState.g.bars - 1e-8, pos * studioState.g.bars);
    if (sequence.isolate && sequence.bar !== Math.floor(bars)) {
      sequence.bar = Math.floor(bars);
      sync();
      composer();
    }
    studioState.elapsed = Math.floor(bars);
    studioState.phase = bars - studioState.elapsed;
    studioState.work!.port.postMessage({ seek: bars });
  } catch (e: any) {
    toast(e.message);
  }
}
