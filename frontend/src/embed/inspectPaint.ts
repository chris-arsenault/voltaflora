import { analyzeSpectrum, SPECTRUM_SIZE } from "../audio/spectrum";
import { drawSpectrumPlot, spectrumRange } from "../components/spectrumPlot";
import {
  emptyTelemetry,
  type WorkletRackSession,
  type WorkletTelemetry,
} from "../audio/workletSession";
import { plotCanvas, renderModuleCanvas, type CanvasPlot } from "../components/panelCanvas";
import type { ModuleNode, Session } from "../engine/model";
import { moduleTitle } from "../modules/moduleNames";
import { clamp, connectedDomain, types } from "../modules/modules";

const SCOPE_SAMPLES = 1024;
const timeBuffer = new Float32Array(2048);
const spectrumSamples = new Float32Array(SPECTRUM_SIZE);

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

function paintMasterSpectrum(el: HTMLCanvasElement, runtime: WorkletRackSession | null): void {
  const chart = plotCanvas(el);
  if (!chart) return;
  const sampleRate = runtime?.readSpectrumSamples(spectrumSamples);
  const frame = sampleRate == null ? null : analyzeSpectrum(spectrumSamples, sampleRate);
  drawSpectrumPlot(chart, frame, spectrumRange(el), runtime?.sampleRate ?? 48000);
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
    inputDomain: connectedDomain(session, node.id + ".In"),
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
