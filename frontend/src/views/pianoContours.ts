import type { Note } from "../engine/model";
import { clamp } from "../engine/values";
import { q } from "../sequencing/music";
import { rowIndex, rowPosition } from "../sequencing/scales";
import { notePitchAt, type TrillSpec, type VibratoSpec } from "../sequencing/slides";

export function hasPitchContour(m: Record<string, unknown> | undefined): boolean {
  return Boolean(m && (m.slides || m.vibrato || m.trill));
}

function slideOnlyContourSvg(
  n: Note,
  w: number,
  rowH: number,
  step: number,
  rows: number[]
): string {
  const pins = n[4]?.slides as Array<[number, number]>;
  const d = n[2] * step;
  const baseRow = rowIndex(rows, n[1]);
  const mid = rowH / 2 - 1;
  const pt = (x: number, y: number): [number, number] => [
    x * d,
    mid + (rowPosition(rows, clamp(n[1] + y, 0, 127)) - baseRow) * rowH,
  ];
  const points: Array<[number, number]> = [[0, mid], ...pins.map(([x, y]) => pt(x, y))];
  if (pins[pins.length - 1][0] < 1) points.push(pt(1, pins[pins.length - 1][1]));
  const stroke = Math.max(4, rowH - 5);
  const path = "M" + points.map((a) => a[0].toFixed(1) + "," + a[1].toFixed(1)).join(" L");
  const [ex, ey] = points[points.length - 1];
  return (
    `<svg class="prCurve" width="${w}" height="${rowH - 2}" aria-hidden="true">` +
    `<path d="${path}" style="stroke-width:${stroke}"/>` +
    `<path class="prCurveHit" d="${path}" style="stroke-width:${rowH}"/>` +
    `<circle cx="${Math.max(0, ex - 2).toFixed(1)}" cy="${ey.toFixed(1)}" r="${Math.min(5, stroke / 2)}"/>` +
    "</svg>"
  );
}

function sampledWavePath(
  n: Note,
  d: number,
  rowH: number,
  bpm: number,
  rows: number[],
  samples: number
): { path: string; endX: number; endY: number } {
  const m = n[4] || {};
  const baseRow = rowIndex(rows, n[1]);
  const mid = rowH / 2 - 1;
  const durationSec = (n[2] * 15) / (bpm || 120);
  const pts: string[] = [];
  let endX = d;
  let endY = mid;
  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const pitch = notePitchAt(n[1], m, u, durationSec);
    const x = u * d;
    const y = mid + (rowPosition(rows, pitch) - baseRow) * rowH;
    pts.push((i === 0 ? "M" : "L") + x.toFixed(1) + "," + y.toFixed(1));
    endX = x;
    endY = y;
  }
  return { path: pts.join(" "), endX, endY };
}

export function noteContourSvg(
  n: Note,
  w: number,
  rowH: number,
  step: number,
  bpm: number,
  rows: number[]
): string {
  const m = n[4] || {};
  if (m.slides && !m.vibrato && !m.trill) {
    return slideOnlyContourSvg(n, w, rowH, step, rows);
  }
  const d = n[2] * step;
  const samples = clamp(Math.ceil(w / 2.5), 28, 180);
  const { path, endX, endY } = sampledWavePath(n, d, rowH, bpm, rows, samples);
  const ribbonW = Math.max(4, rowH - 5);
  const waveW = m.trill ? 2.1 : 2.2;
  const body = m.slides
    ? `<path class="prRibbon" d="${path}" style="stroke-width:${ribbonW}"/>`
    : `<rect class="prWaveBase" x="0" y="0" width="${w}" height="${Math.max(3, rowH - 2)}" rx="4"/>`;
  const handle = m.slides
    ? `<circle cx="${Math.max(0, endX - 2).toFixed(1)}" cy="${endY.toFixed(1)}" r="${Math.min(5, ribbonW / 2)}"/>`
    : "";
  return (
    `<svg class="prCurve prWaveCurve" width="${w}" height="${rowH - 2}" aria-hidden="true">` +
    body +
    `<path class="prWave" d="${path}" style="stroke-width:${waveW}"/>` +
    `<path class="prCurveHit" d="${path}" style="stroke-width:${Math.max(rowH, 14)}"/>` +
    handle +
    "</svg>"
  );
}

function findLinkedTarget(list: Note[], a: Note, idx: number): Note | undefined {
  const m = a[4];
  if (m?.to) return list.find((b) => b[4]?.id === m.to);
  const voice = m?.voice || 1;
  const aEnd = q(a[0] + a[2]);
  for (let j = idx + 1; j < list.length; j++) {
    const b = list[j];
    if (q(b[0]) === aEnd && (b[4]?.voice || 1) === voice) return b;
  }
  return undefined;
}

export function slurArcsSvg(
  list: Note[],
  rows: number[],
  rowH: number,
  step: number,
  start: number,
  sheetW: number,
  sheetH: number
): string {
  const paths: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const m = a[4];
    if (!m?.slur && !m?.tie) continue;
    const b = findLinkedTarget(list, a, i);
    if (!b) continue;
    const x1 = (a[0] + Math.min(a[2] * 0.5, 0.5) - start) * step;
    const x2 = (b[0] + Math.min(b[2] * 0.35, 0.5) - start) * step;
    const y1 = rowIndex(rows, a[1]) * rowH + 2;
    const y2 = rowIndex(rows, b[1]) * rowH + 2;
    const lift = clamp(Math.abs(x2 - x1) * 0.14, 9, 20);
    const cy = Math.max(2, Math.min(y1, y2) - lift);
    const mx = (x1 + x2) * 0.5;
    const cls = m.tie ? "prTieArc" : "prSlurArc";
    paths.push(
      `<path class="${cls}" d="M${x1.toFixed(1)},${y1.toFixed(1)} Q${mx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}"/>`
    );
  }
  if (!paths.length) return "";
  return `<svg class="prArcs" width="${sheetW}" height="${sheetH}" aria-hidden="true">${paths.join("")}</svg>`;
}

export function strumGuideSvg(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  sheetW: number,
  sheetH: number
): string {
  return (
    `<svg class="prStrumOverlay" width="${sheetW}" height="${sheetH}" aria-hidden="true">` +
    `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>` +
    `<circle cx="${x0.toFixed(1)}" cy="${y0.toFixed(1)}" r="4"/>` +
    `<circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="4"/>` +
    "</svg>"
  );
}

function noteNearStrumBand(
  n: Note,
  anchorT: number,
  windowSixteenths: number,
  loY: number,
  hiY: number,
  rows: number[],
  rowH: number
): boolean {
  const ny = (rowIndex(rows, n[1]) + 0.5) * rowH;
  if (ny < loY || ny > hiY) return false;
  return Math.abs(n[0] - anchorT) <= windowSixteenths || (n[0] <= anchorT && n[0] + n[2] > anchorT);
}

export function findStrumChord(
  notes: Note[],
  selectedIds: Set<string>,
  anchorT: number,
  y0: number,
  y1: number,
  rows: number[],
  rowH: number,
  windowSixteenths: number
): number[] {
  const loY = Math.min(y0, y1) - rowH * 0.6;
  const hiY = Math.max(y0, y1) + rowH * 0.6;
  const crossed: number[] = [];
  for (let i = 0; i < notes.length; i++) {
    if (noteNearStrumBand(notes[i], anchorT, windowSixteenths, loY, hiY, rows, rowH))
      crossed.push(i);
  }
  if (crossed.length >= 2 || selectedIds.size < 2) return crossed;
  const selIndices = notes
    .map((n, i) => (selectedIds.has(n[4]?.id as string) ? i : -1))
    .filter((i) => i >= 0);
  return selIndices.length >= 2 ? selIndices : crossed;
}

export function formatVibratoLabel(v: VibratoSpec): string {
  const [depth, rate, startU] = v;
  return (
    `vibrato ±${depth} st · ${rate} Hz` + (startU > 0 ? ` @ ${Math.round(startU * 100)}%` : "")
  );
}

export function formatTrillLabel(t: TrillSpec): string {
  const [interval, steps, startU] = t;
  const sign = interval > 0 ? "+" : "";
  return (
    `trill ${sign}${interval} st ×${steps}` + (startU > 0 ? ` @ ${Math.round(startU * 100)}%` : "")
  );
}

export function nextScalePitchOffset(rows: number[], basePitch: number, deltaRow = -1): number {
  const idx = rowIndex(rows, basePitch);
  const nextIdx = clamp(idx + deltaRow, 0, rows.length - 1);
  const diff = Math.round((rows[nextIdx] - basePitch) * 100) / 100;
  return Math.abs(diff) >= 0.05 ? diff : 2;
}
