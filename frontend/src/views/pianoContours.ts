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

export function toggleOrnamentMarks(sel: Note[], kind: "vibrato" | "trill"): void {
  const enable = !sel[0]?.[4]?.[kind];
  for (const note of sel) {
    const m = (note[4] ??= {});
    if (!enable) delete m[kind];
    else m[kind] = kind === "vibrato" ? [0.5, 5.5, 0] : [2, 6, 0];
  }
}

export function slurPreviewArcSvg(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  snapped: boolean,
  sheetW: number,
  sheetH: number
): string {
  const lift = clamp(Math.abs(x2 - x1) * 0.16, 12, 26);
  const cy = Math.max(2, Math.min(y1, y2) - lift);
  const mx = (x1 + x2) * 0.5;
  const cls = snapped ? "prSlurPreview snapped" : "prSlurPreview";
  return (
    `<svg class="prStrumOverlay" width="${sheetW}" height="${sheetH}" aria-hidden="true">` +
    `<path class="${cls}" d="M${x1.toFixed(1)},${y1.toFixed(1)} Q${mx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}"/>` +
    `<circle cx="${x2.toFixed(1)}" cy="${y2.toFixed(1)}" r="${snapped ? 5 : 3.5}"/>` +
    "</svg>"
  );
}

export function findSlurTarget(
  list: Note[],
  source: Note,
  posX: number,
  posY: number,
  rows: number[],
  rowH: number,
  start: number,
  step: number
): Note | undefined {
  let best: Note | undefined;
  let bestDist = Infinity;
  for (const b of list) {
    if (b === source || b[0] <= source[0]) continue;
    const bx = (b[0] - start) * step;
    const bw = Math.max(8, b[2] * step);
    const by = (rowIndex(rows, b[1]) + 0.5) * rowH;
    const dx = Math.max(0, bx - posX, posX - (bx + bw));
    const dy = Math.abs(posY - by);
    if (dx <= 18 && dy <= rowH * 0.85) {
      const dist = dx + dy;
      if (dist < bestDist) {
        bestDist = dist;
        best = b;
      }
    }
  }
  return best;
}
