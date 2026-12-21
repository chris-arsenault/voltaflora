import {
  emptyTelemetry,
  type WorkletRackSession,
  type WorkletTelemetry,
} from "../audio/workletSession";
import { plotCanvas, renderModuleCanvas, type CanvasPlot } from "../components/panelCanvas";
import type { ModuleNode, Session } from "../engine/model";
import { moduleTitle } from "../modules/moduleNames";
import { clamp, types } from "../modules/modules";

const SCOPE_SAMPLES = 1024;
const SPECTRUM_BINS = 48;
const MIN_FREQ_HZ = 30;
const MAX_FREQ_HZ = 16000;
const MIN_DB = -78;

const timeBuffer = new Float32Array(2048);
const freqBuffer = new Float32Array(1024);

function findRisingZeroCrossing(buf: Float32Array, searchLen: number): number {
  for (let i = 1; i < searchLen; i++) {
    if (buf[i - 1] <= 0 && buf[i] > 0) return i;
  }
  return 0;
}

function formatDbfs(peak: number): string {
  return peak > 1e-4 ? `${(20 * Math.log10(peak)).toFixed(1)} dBFS` : "−∞ dBFS";
}

function drawCaption(chart: CanvasPlot, leftText: string, rightText: string, color: string): void {
  const { c, w, h } = chart;
  c.save();
  c.font = "11px monospace";
  c.fillStyle = color;
  c.textAlign = "left";
  c.fillText(leftText, 8, h - 7);
  if (rightText) {
    c.textAlign = "right";
    c.fillStyle = "#9fb3ad";
    c.fillText(rightText, w - 8, h - 7);
  }
  c.restore();
}

function paintMasterScope(el: HTMLCanvasElement, runtime: WorkletRackSession | null): void {
  const chart = plotCanvas(el);
  if (!chart) return;
  chart.grid(32, 24);
  const live = runtime?.readTimeDomain(timeBuffer) ?? false;
  if (!live) {
    chart.line(() => 0.5, "#89dfbf55", 1.2);
    drawCaption(chart, "Master Scope", "Press Play", "#89dfbf");
    return;
  }
  let peak = 0;
  for (let i = 0; i < timeBuffer.length; i++) {
    peak = Math.max(peak, Math.abs(timeBuffer[i]));
  }
  const span = Math.min(SCOPE_SAMPLES, timeBuffer.length >> 1);
  const offset = findRisingZeroCrossing(timeBuffer, timeBuffer.length - span);
  chart.line(
    (x) => 0.5 - 0.42 * clamp(timeBuffer[offset + Math.round(x * (span - 1))], -1, 1),
    "#89dfbf",
    1.7
  );
  drawCaption(chart, "Master Scope", formatDbfs(peak), "#89dfbf");
}

function sampleLogSpectrumBin(
  bins: Float32Array,
  sampleRate: number,
  binIndex: number
): { norm: number; hz: number; db: number } {
  const nyquist = sampleRate * 0.5;
  const hiMax = Math.min(MAX_FREQ_HZ, nyquist);
  const t0 = binIndex / SPECTRUM_BINS;
  const t1 = (binIndex + 1) / SPECTRUM_BINS;
  const f0 = MIN_FREQ_HZ * (hiMax / MIN_FREQ_HZ) ** t0;
  const f1 = MIN_FREQ_HZ * (hiMax / MIN_FREQ_HZ) ** t1;
  const k0 = Math.max(1, Math.floor((f0 / nyquist) * bins.length));
  const k1 = Math.min(bins.length - 1, Math.max(k0, Math.ceil((f1 / nyquist) * bins.length)));
  let maxDb = -120;
  let maxK = k0;
  for (let k = k0; k <= k1; k++) {
    if (bins[k] > maxDb) {
      maxDb = bins[k];
      maxK = k;
    }
  }
  const norm = clamp((maxDb - MIN_DB) / -MIN_DB, 0, 1);
  return { norm, hz: (maxK * nyquist) / bins.length, db: maxDb };
}

function paintMasterSpectrum(el: HTMLCanvasElement, runtime: WorkletRackSession | null): void {
  const chart = plotCanvas(el);
  if (!chart) return;
  chart.grid(32, 24);
  const res = runtime?.readFrequencyDb(freqBuffer) ?? { ok: false, sampleRate: 48000 };
  if (!res.ok) {
    drawCaption(chart, "Master Spectrum", "30 Hz – 16 kHz", "#85cbee");
    return;
  }
  const { c, w, h } = chart;
  const floorY = h * 0.78;
  const maxBarH = h * 0.66;
  const colW = (w - 16) / SPECTRUM_BINS;
  let peakDb = -120;
  let peakHz = 0;

  c.fillStyle = "#85cbee";
  for (let i = 0; i < SPECTRUM_BINS; i++) {
    const { norm, hz, db } = sampleLogSpectrumBin(freqBuffer, res.sampleRate, i);
    if (db > peakDb) {
      peakDb = db;
      peakHz = hz;
    }
    const barH = Math.max(1.5, norm * maxBarH);
    c.fillRect(8 + i * colW, floorY - barH, Math.max(1.5, colW - 2), barH);
  }
  const peakText = peakDb > MIN_DB + 4 ? `Peak ${Math.round(peakHz)} Hz` : "Silent";
  drawCaption(chart, "Master Spectrum", peakText, "#85cbee");
}

function findInspectNode(session: Session, target: string): ModuleNode | undefined {
  if (target === "master-scope" || target === "master-spectrum") return undefined;
  return session.nodes.find((n) => n.id === target);
}

export function resolveInspectLabel(session: Session, target: string): string {
  const found = findInspectNode(session, target);
  if (found) {
    const def = types[found.t];
    return def ? moduleTitle(found, def.name) : found.id;
  }
  if (target === "spectrum" || target === "master-spectrum") return "Spectrum Analyzer";
  if (target === "scope" || target === "master-scope") return "Oscilloscope";
  return target;
}

export function collectInspectedModuleIds(
  session: Session,
  targets: readonly string[] | undefined
): string[] {
  if (!targets) return [];
  const ids: string[] = [];
  for (const t of targets) {
    const n = findInspectNode(session, t);
    if (n) ids.push(n.id);
  }
  return ids;
}

function paintInspectNodeCanvas(
  el: HTMLCanvasElement,
  node: ModuleNode,
  session: Session,
  tel: WorkletTelemetry,
  isRunning: boolean,
  isLive: boolean,
  banksLoading: boolean
): void {
  renderModuleCanvas(el, node, {
    running: isRunning,
    bpm: session.bpm,
    clip: Boolean(session.clip),
    phase: tel.phase,
    live: isLive ? (tel.display.panels?.[node.id] ?? null) : null,
    effective: tel.effective,
    signals: tel.signals,
    traces: tel.traces,
    phases: tel.phases,
    banksLoading,
    large: true,
  });
}

export function paintInspectCanvases(
  root: HTMLElement,
  session: Session,
  runtime: WorkletRackSession | null
): void {
  const canvases = root.querySelectorAll<HTMLCanvasElement>("canvas[data-inspect-target]");
  const tel = runtime ? runtime.telemetry : emptyTelemetry();
  const isRunning = Boolean(runtime?.running);
  const isLive = Boolean(isRunning && tel.display.live);
  const banksLoading = Boolean(runtime?.banksLoading);

  for (const el of canvases) {
    const target = el.dataset.inspectTarget ?? "";
    const node = findInspectNode(session, target);
    if (node) {
      paintInspectNodeCanvas(el, node, session, tel, isRunning, isLive, banksLoading);
    } else if (target === "spectrum" || target === "master-spectrum") {
      paintMasterSpectrum(el, runtime);
    } else {
      paintMasterScope(el, runtime);
    }
  }
}
