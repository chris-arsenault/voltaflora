import { AudioHealthMonitor, type AudioHealthInput, type LoadDetail } from "../audio/diagnostics";
import { showUsage } from "../audio/usage";
import { studioState } from "./state";

export const healthMonitor = new AudioHealthMonitor();

function showDiagnosticToast(message: string): void {
  const el = document.querySelector<HTMLElement>("#toast");
  if (!el) return;
  el.textContent = message;
  el.dataset.diagnostic = "true";
  clearTimeout(studioState.timer);
  studioState.timer = setTimeout(() => {
    if (el.dataset.diagnostic === "true") {
      el.textContent = "";
      delete el.dataset.diagnostic;
    }
  }, 5200);
}

function clearDiagnosticToast(): void {
  const el = document.querySelector<HTMLElement>("#toast");
  if (el?.dataset.diagnostic === "true") {
    el.textContent = "";
    delete el.dataset.diagnostic;
  }
}

function readHealthInput(): AudioHealthInput {
  const hasWorklet = Boolean(studioState.work);
  const display = studioState.display as { cpu?: number | null; loadDetail?: LoadDetail | null };
  return {
    load: hasWorklet ? (display.cpu ?? null) : 0,
    detail: display.loadDetail ?? null,
    running: Boolean(studioState.run),
    hasWorklet,
    ctxState: studioState.ctx?.state ?? null,
    ctxTime: studioState.ctx?.currentTime ?? null,
    wallTimeMs: performance.now(),
    hidden: document.hidden,
  };
}

export function syncAudioHealth(): void {
  if (typeof document === "undefined") return;
  const input = readHealthInput();
  const snapshot = healthMonitor.update(input);
  showUsage(input.load, snapshot);
  if (snapshot.toastMessage) showDiagnosticToast(snapshot.toastMessage);
  else if (snapshot.clearToast) clearDiagnosticToast();
}

export function reportProcessorCrash(): void {
  healthMonitor.reportFault(
    "processorerror",
    "Audio processor crashed — output stopped. Press Play to restart the audio engine."
  );
  syncAudioHealth();
}

export function reportSuspendedContext(state: string): void {
  healthMonitor.reportFault(
    "suspended",
    "Audio output is suspended (" + state + ") — click Play or check your audio output device."
  );
  syncAudioHealth();
}
