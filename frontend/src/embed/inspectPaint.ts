import { MASTER_SPECTRUM_FFT_SIZE, ReassignedSpectrum } from "../audio/reassignedSpectrum";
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
const MIN_FREQ_HZ = 20;
const MAX_FREQ_HZ = 16000;
const MIN_DB = -80;
const PLOT_LEFT = 30;
const PLOT_RIGHT = 8;

const timeBuffer = new Float32Array(2048);
let spectrum: ReassignedSpectrum | undefined;
let columnPower = new Float64Array(0);
let weightedFrequency = new Float64Array(0);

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

function drawSpectrumAxes(
  { c, w, h }: CanvasPlot,
  xAt: (hz: number) => number,
  yAt: (db: number) => number
): void {
  c.font = "10px monospace";
  c.fillStyle = "#9fb3ad";
  c.fillText("dBFS", 5, 11);
  c.strokeStyle = "#ffffff18";
  c.beginPath();
  for (const db of [0, -40, MIN_DB]) {
    const y = yAt(db);
    c.fillText(String(db), 5, y + 3);
    c.moveTo(xAt(MIN_FREQ_HZ), y);
    c.lineTo(xAt(MAX_FREQ_HZ), y);
  }
  const ticks = w < 330 ? [20, 100, 1000, 16000] : [20, 50, 100, 200, 500, 1000, 2000, 5000, 16000];
  for (const hz of ticks) {
    const x = xAt(hz);
    const label = hz < 1000 ? String(hz) : `${hz / 1000}k`;
    c.textAlign = "center";
    if (hz === MIN_FREQ_HZ) c.textAlign = "left";
    if (hz === MAX_FREQ_HZ) c.textAlign = "right";
    c.fillText(hz === MAX_FREQ_HZ ? `${label} Hz` : label, x, h - 4);
    c.moveTo(x, yAt(0));
    c.lineTo(x, yAt(MIN_DB));
  }
  c.stroke();
}

function drawSpectrumTrace(
  { c, w }: CanvasPlot,
  spectrum: ReassignedSpectrum,
  binHz: number,
  xAt: (hz: number) => number,
  yAt: (db: number) => number
): number | null {
  if (columnPower.length < w) {
    columnPower = new Float64Array(w);
    weightedFrequency = new Float64Array(w);
  }
  columnPower.fill(0, 0, w);
  weightedFrequency.fill(0, 0, w);
  const { frequencyBins, power } = spectrum;
  for (let bin = 1; bin < frequencyBins.length; bin++) {
    const hz = frequencyBins[bin] * binHz;
    if (hz < MIN_FREQ_HZ || hz > MAX_FREQ_HZ) continue;
    const column = Math.round(xAt(hz));
    columnPower[column] += power[bin];
    weightedFrequency[column] += hz * power[bin];
  }
  c.beginPath();
  let peakColumn = PLOT_LEFT;
  for (let x = PLOT_LEFT; x <= w - PLOT_RIGHT; x++) {
    if (columnPower[x] > columnPower[peakColumn]) peakColumn = x;
    c.lineTo(x, yAt(10 * Math.log10(columnPower[x])));
  }
  c.strokeStyle = "#85cbee";
  c.stroke();
  const peakPower = columnPower[peakColumn];
  return 10 * Math.log10(peakPower) > MIN_DB ? weightedFrequency[peakColumn] / peakPower : null;
}

function paintMasterSpectrum(el: HTMLCanvasElement, runtime: WorkletRackSession | null): void {
  const chart = plotCanvas(el);
  if (!chart) return;
  const { c, w, h } = chart;
  if (w <= PLOT_LEFT + PLOT_RIGHT) return;
  const logSpan = Math.log(MAX_FREQ_HZ / MIN_FREQ_HZ);
  const plotWidth = w - PLOT_LEFT - PLOT_RIGHT;
  const xAt = (hz: number) => PLOT_LEFT + (plotWidth * Math.log(hz / MIN_FREQ_HZ)) / logSpan;
  const yAt = (db: number) => 18 + (h - 36) * clamp(db / MIN_DB, 0, 1);
  c.save();
  drawSpectrumAxes(chart, xAt, yAt);
  let status = "Press Play";
  if (runtime?.running) {
    spectrum ??= new ReassignedSpectrum();
    const sampleRate = runtime.readSpectrumSamples(spectrum.samples);
    if (sampleRate != null) {
      spectrum.compute();
      const peakHz = drawSpectrumTrace(
        chart,
        spectrum,
        sampleRate / MASTER_SPECTRUM_FFT_SIZE,
        xAt,
        yAt
      );
      status = peakHz === null ? "No peak in range" : `Peak ${Math.round(peakHz)} Hz`;
    }
  }
  c.textAlign = "right";
  c.fillStyle = "#85cbee";
  c.fillText(status, w - 8, 11);
  c.restore();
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
