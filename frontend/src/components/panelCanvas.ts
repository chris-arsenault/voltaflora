import type { SpectrumFrame } from "../audio/spectrum";
import type { ModuleDefinition, ModuleNode } from "../engine/model";
import { actual, types } from "../modules/modules";
import { ready } from "../samples/sampleBanks";
import { waveform, windowOf } from "../samples/waveform";
import { drawPanel } from "./visualPanels";
import { drawSpectrumPlot, spectrumRange } from "./spectrumPlot";

export interface CanvasPlot {
  c: CanvasRenderingContext2D;
  w: number;
  h: number;
  line: (f: (x: number) => number, col: string, width?: number, fill?: boolean) => void;
  grid: (dx?: number, dy?: number) => void;
  dot: (x: number, y: number, r: number, col: string) => void;
}

export interface LivePanelFeed {
  controls?: Record<string, number>;
  voices?: Array<{ stage?: string; level: number; lane?: number }>;
  lane?: number;
  keys?: Array<[number, number]>;
  bounds?: unknown;
  ports?: Record<string, unknown>;
  [field: string]: unknown;
}

export interface ModuleCanvasFrame {
  running: boolean;
  bpm: number;
  clip: boolean;
  phase: number;
  live: LivePanelFeed | null;
  effective: Record<string, number>;
  signals: Record<string, number>;
  traces: Record<string, unknown>;
  phases: Record<string, unknown>;
  banksLoading?: boolean;
  cursors?: number[];
  selected?: number;
  large?: boolean;
  sampleRate?: number;
  /** The type of signal plugged into the module's In socket. */
  inputDomain?: string;
}

export function plotCanvas(el: HTMLCanvasElement): CanvasPlot | null {
  const w = el.clientWidth;
  const h = el.clientHeight;
  if (!w || !h) return null;
  const c = el.getContext("2d");
  if (!c) return null;
  if (el.width !== w * 2 || el.height !== h * 2) {
    el.width = w * 2;
    el.height = h * 2;
  }
  c.setTransform(2, 0, 0, 2, 0, 0);
  c.clearRect(0, 0, w, h);

  const line = (f: (x: number) => number, col: string, width = 1.5, fill = false) => {
    c.beginPath();
    for (let i = 0; i <= w; i++) c.lineTo(i, h * f(i / w));
    c.strokeStyle = col;
    c.lineWidth = width;
    c.stroke();
    if (fill) {
      c.lineTo(w, h);
      c.lineTo(0, h);
      const grad = c.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, `${col}50`);
      grad.addColorStop(1, `${col}02`);
      c.fillStyle = grad;
      c.fill();
    }
  };

  const grid = (dx = w / 12, dy = h / 4) => {
    c.fillStyle = "#ffffff0d";
    for (let x = 0; x < w; x += dx) c.fillRect(x, 0, 1, h);
    for (let y = 0; y < h; y += dy) c.fillRect(0, y, w, 1);
  };

  const dot = (x: number, y: number, r: number, col: string) => {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = col;
    c.fill();
  };

  return { c, w, h, line, grid, dot };
}

function resolveParamNorm(
  n: ModuleNode,
  k: string,
  base: number,
  live: LivePanelFeed | null,
  effective: Record<string, number>
): number {
  if (!live || n.t === "sampler") return base;
  return live.controls?.[k] ?? effective[`${n.id}.${k}`] ?? base;
}

function resolveActualParams(
  n: ModuleNode,
  d: ModuleDefinition,
  live: LivePanelFeed | null,
  effective: Record<string, number>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, base] of Object.entries(n.p)) {
    out[k] = actual(d.params[k], resolveParamNorm(n, k, base, live, effective));
  }
  return out;
}

function formatMonitorInfo(running: boolean, live: LivePanelFeed | null): string {
  const lead = live?.voices?.[0];
  let status = "Stopped";
  if (lead?.stage) status = lead.stage;
  else if (live) status = "Live";
  else if (running) status = "Inactive";
  const voice = live?.lane == null ? "" : ` · V${live.lane + 1}`;
  const level = lead ? ` · ${Math.round(lead.level * 100)}%` : "";
  return `${status}${voice}${level}`;
}

function readSamplerBankKey(n: ModuleNode): string | undefined {
  if (!n.sample || typeof n.sample !== "object") return undefined;
  const bank = (n.sample as { bank?: unknown }).bank;
  return typeof bank === "string" ? bank : undefined;
}

function syncSamplerZoneIndex(n: ModuleNode, live: LivePanelFeed | null): void {
  const keys = live?.keys;
  if (!keys) return;
  const win = windowOf(n);
  const zone = keys.find(([, idx]) => idx >= 0)?.[1];
  if (zone != null && win.span === 1) win.index = zone;
}

function drawSamplerBody(
  chart: CanvasPlot,
  n: ModuleNode,
  p: Record<string, number>,
  frame: ModuleCanvasFrame
): void {
  syncSamplerZoneIndex(n, frame.live);
  const bankKey = readSamplerBankKey(n);
  if (bankKey && !ready(bankKey)) {
    const msg = frame.banksLoading ? "Loading recordings…" : "Bank unavailable";
    chart.c.fillText(msg, 12, chart.h / 2);
    return;
  }
  waveform(n, chart.w, chart.h, chart.c, p, frame.cursors ?? [], frame.live?.bounds);
}

function drawBypassBadge(chart: CanvasPlot): void {
  const { c, w } = chart;
  c.globalAlpha = 1;
  c.fillStyle = "#19201f";
  c.fillRect(w - 62, 3, 59, 16);
  c.font = "10px monospace";
  c.textAlign = "left";
  c.fillStyle = "#ffbd90";
  c.fillText("BYPASS", w - 53, 15);
}

function buildDrawContext(
  chart: CanvasPlot,
  n: ModuleNode,
  d: ModuleDefinition,
  p: Record<string, number>,
  frame: ModuleCanvasFrame
) {
  const live = frame.live;
  return {
    ...chart,
    n,
    d,
    p,
    col: d.color,
    live,
    bpm: frame.bpm,
    clip: frame.clip,
    phase: frame.phase,
    signals: live ? frame.signals : {},
    trace: live ? (frame.traces[n.id] ?? null) : null,
    inputDomain: frame.inputDomain,
    phases: live ? (frame.phases[n.id] ?? null) : null,
  };
}

function drawStandardBody(
  chart: CanvasPlot,
  n: ModuleNode,
  d: ModuleDefinition,
  p: Record<string, number>,
  frame: ModuleCanvasFrame
): void {
  const { c, h } = chart;
  if (n.bypass) c.globalAlpha = 0.4;
  const context = buildDrawContext(chart, n, d, p, frame);
  const large = Boolean(frame.large) || (n.t === "mycelium" && h > 150);
  drawPanel(context, frame.selected ?? -1, large);
  if (n.bypass) drawBypassBadge(chart);
}

export function renderModuleCanvas(
  el: HTMLCanvasElement,
  n: ModuleNode,
  frame: ModuleCanvasFrame
): void {
  const chart = plotCanvas(el);
  const d = types[n.t];
  if (!chart || !d) return;
  const info = formatMonitorInfo(frame.running, frame.live);
  if (el.dataset.monitor !== info) el.dataset.monitor = info;
  if (n.t === "spectrum") {
    renderSpectrumCanvas(el, chart, frame);
    return;
  }
  const p = resolveActualParams(n, d, frame.live, frame.effective);
  const { c, grid } = chart;

  c.save();
  if (frame.large) grid(32, 32);
  else grid();
  c.fillStyle = d.color;
  c.strokeStyle = d.color;
  c.lineWidth = 1.5;

  if (n.t === "sampler") {
    drawSamplerBody(chart, n, p, frame);
  } else {
    drawStandardBody(chart, n, d, p, frame);
  }
  c.restore();
}

function renderSpectrumCanvas(el: HTMLCanvasElement, chart: CanvasPlot, frame: ModuleCanvasFrame) {
  const spectrum = frame.live?.ports?.Bins as SpectrumFrame | undefined;
  const sampleRate = spectrum?.binHz ? 2 * spectrum.binHz * (spectrum.data.length - 1) : 48000;
  drawSpectrumPlot(
    chart,
    spectrum?.centers ? spectrum : null,
    spectrumRange(el),
    frame.sampleRate ?? sampleRate
  );
}
