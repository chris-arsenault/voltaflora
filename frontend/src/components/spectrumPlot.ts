import type { SpectrumFrame } from "../audio/spectrum";
import { clamp } from "../engine/values";
import type { CanvasPlot } from "./panelCanvas";

export type SpectrumRange = "music" | "nyquist";
export const spectrumRanges = [
  ["music", "Music"],
  ["nyquist", "Nyquist"],
] as const;

const MUSIC_MIN = 20;
const MUSIC_MAX = 5000;
const FLOOR_DB = -80;
const LEFT = 30;
const RIGHT = 8;
const COLOR = "#9ad9e4";

let columnPower = new Float64Array(0);
let weightedFrequency = new Float64Array(0);

export function spectrumRange(canvas: HTMLCanvasElement): SpectrumRange {
  const select = canvas.parentElement?.querySelector<HTMLSelectElement>("[data-spectrum-range]");
  return select?.value === "nyquist" ? "nyquist" : "music";
}

function hzLabel(hz: number): string {
  return hz >= 1000 ? `${+(hz / 1000).toFixed(2)}k` : String(Math.round(hz));
}

function drawAxes(
  { c, w, h }: CanvasPlot,
  ticks: readonly number[],
  xAt: (hz: number) => number,
  yAt: (db: number) => number
): void {
  c.font = "10px monospace";
  c.textAlign = "left";
  c.fillStyle = "#9fb3ad";
  c.fillText("dBFS", 5, 12);
  c.strokeStyle = "#ffffff18";
  c.lineWidth = 1;
  c.beginPath();
  for (const db of [0, -40, FLOOR_DB]) {
    const y = yAt(db);
    c.fillText(String(db), 5, y + 3);
    c.moveTo(LEFT, y);
    c.lineTo(w - RIGHT, y);
  }
  ticks.forEach((hz, i) => {
    const x = xAt(hz);
    const label = hzLabel(hz);
    c.textAlign = "center";
    if (i === 0) c.textAlign = "left";
    if (i === ticks.length - 1) c.textAlign = "right";
    c.fillText(i === ticks.length - 1 ? `${label} Hz` : label, x, h - 4);
    c.moveTo(x, yAt(0));
    c.lineTo(x, yAt(FLOOR_DB));
  });
  c.stroke();
}

function drawTrace(
  { c, w }: CanvasPlot,
  { data, centers, binHz }: SpectrumFrame,
  xAt: (hz: number) => number,
  yAt: (db: number) => number
): string {
  if (columnPower.length < w) {
    columnPower = new Float64Array(w);
    weightedFrequency = new Float64Array(w);
  }
  columnPower.fill(0, 0, w);
  weightedFrequency.fill(0, 0, w);
  for (let bin = 0; bin < data.length; bin++) {
    const hz = centers[bin] * binHz;
    const column = Math.round(xAt(hz));
    if (!(column >= LEFT && column <= w - RIGHT)) continue;
    const power = data[bin] ** 2;
    columnPower[column] += power;
    weightedFrequency[column] += hz * power;
  }
  c.beginPath();
  let peak = LEFT;
  for (let x = LEFT; x <= w - RIGHT; x++) {
    if (columnPower[x] > columnPower[peak]) peak = x;
    c.lineTo(x, yAt(10 * Math.log10(columnPower[x])));
  }
  c.strokeStyle = COLOR;
  c.stroke();
  const power = columnPower[peak];
  return 10 * Math.log10(power) > FLOOR_DB
    ? `Peak ${Math.round(weightedFrequency[peak] / power)} Hz`
    : "No peak in range";
}

function musicTicks(width: number): number[] {
  return width < 300
    ? [MUSIC_MIN, 100, 500, MUSIC_MAX]
    : [MUSIC_MIN, 50, 100, 200, 500, 1000, 2000, MUSIC_MAX];
}

export function drawSpectrumPlot(
  chart: CanvasPlot,
  frame: SpectrumFrame | null,
  range: SpectrumRange,
  sampleRate: number,
  hasRangeControl = true
): void {
  const { c, w, h } = chart;
  const span = w - LEFT - RIGHT;
  if (span <= 0 || h < 40) return;
  const nyquist = sampleRate / 2;
  const musicMax = Math.min(MUSIC_MAX, nyquist);
  const logSpan = Math.log(musicMax / MUSIC_MIN);
  const xAt =
    range === "music"
      ? (hz: number) => LEFT + (span * Math.log(hz / MUSIC_MIN)) / logSpan
      : (hz: number) => LEFT + (span * hz) / nyquist;
  const ticks =
    range === "music"
      ? [...musicTicks(w).filter((hz) => hz < musicMax), musicMax]
      : [0, nyquist / 4, nyquist / 2, (3 * nyquist) / 4, nyquist];
  const yAt = (db: number) => 23 + (h - 41) * clamp(db / FLOOR_DB, 0, 1);
  c.save();
  drawAxes(chart, ticks, xAt, yAt);
  const status = frame ? drawTrace(chart, frame, xAt, yAt) : "Press Play";
  c.textAlign = "left";
  c.fillStyle = COLOR;
  c.fillText(status, 38, 12, Math.max(1, w - (hasRangeControl ? 113 : 45)));
  c.restore();
}
