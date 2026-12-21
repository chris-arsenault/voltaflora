import type { Note } from "../engine/model";
import { clamp } from "../engine/values";
import { q } from "../sequencing/music";
import { rowIndex, rowPosition } from "../sequencing/scales";
import type { TrillSpec, VibratoSpec } from "../sequencing/slides";

interface ChordStack {
  t: number;
  notes: Note[];
  topY: number;
  botY: number;
  topX: number;
  botX: number;
  strummed: boolean;
  active: boolean;
}

function groupChordStacks(
  list: Note[],
  selectedIds: Set<string>,
  rows: number[],
  rowH: number,
  step: number,
  start: number
): ChordStack[] {
  const byTime = new Map<number, Note[]>();
  for (const n of list) {
    const t = q(n[0]);
    const bucket = byTime.get(t);
    if (bucket) bucket.push(n);
    else byTime.set(t, [n]);
  }
  const stacks: ChordStack[] = [];
  for (const [t, group] of byTime) {
    if (group.length < 2) continue;
    const byY = group.slice().sort((a, b) => rowIndex(rows, a[1]) - rowIndex(rows, b[1]));
    const topNote = byY[0];
    const botNote = byY[byY.length - 1];
    if (topNote[1] === botNote[1]) continue;
    const baseX = (t - start) * step + 1;
    const topStrum = typeof topNote[4]?.strum === "number" ? topNote[4].strum : 0;
    const botStrum = typeof botNote[4]?.strum === "number" ? botNote[4].strum : 0;
    stacks.push({
      t,
      notes: byY,
      topY: rowIndex(rows, topNote[1]) * rowH + 2,
      botY: (rowIndex(rows, botNote[1]) + 1) * rowH - 2,
      topX: baseX + topStrum * step,
      botX: baseX + botStrum * step,
      strummed: byY.some((n) => typeof n[4]?.strum === "number" && n[4].strum > 0),
      active: byY.some((n) => selectedIds.has(String(n[4]?.id ?? ""))),
    });
  }
  return stacks;
}

function chordStrumGroupsMarkup(
  list: Note[],
  selectedIds: Set<string>,
  rows: number[],
  rowH: number,
  step: number,
  start: number
): string {
  const stacks = groupChordStacks(list, selectedIds, rows, rowH, step, start);
  return stacks
    .map((s) => {
      const cls = "prChordLine" + (s.strummed ? " strummed" : "") + (s.active ? " active" : "");
      const midY = ((s.topY + s.botY) * 0.5).toFixed(1);
      const coords =
        `x1="${s.topX.toFixed(1)}" y1="${s.topY.toFixed(1)}" ` +
        `x2="${s.botX.toFixed(1)}" y2="${s.botY.toFixed(1)}"`;
      return (
        `<g class="${cls}" data-chord-t="${s.t}">` +
        `<line class="prStrumDash" ${coords}/>` +
        `<line class="prStrumHit" data-sculpt="strum" data-chord-t="${s.t}" ` +
        `data-chord-mid="${midY}" ${coords}/>` +
        "</g>"
      );
    })
    .join("");
}

export function chordStrumLinesSvg(
  list: Note[],
  selectedIds: Set<string>,
  rows: number[],
  rowH: number,
  step: number,
  start: number,
  sheetW: number,
  sheetH: number
): string {
  const body = chordStrumGroupsMarkup(list, selectedIds, rows, rowH, step, start);
  if (!body) return "";
  return `<svg class="prSculptSvg" width="${sheetW}" height="${sheetH}" aria-hidden="true">${body}</svg>`;
}

function diamondPoints(cx: number, cy: number, r: number): string {
  return `${cx.toFixed(1)},${(cy - r).toFixed(1)} ${(cx + r).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(cy + r).toFixed(1)} ${(cx - r).toFixed(1)},${cy.toFixed(1)}`;
}

function vibratoPinsMarkup(
  idx: number,
  n: Note,
  vib: VibratoSpec,
  noteX: number,
  noteW: number,
  rows: number[],
  rowH: number
): string {
  const [depth, , startU] = vib;
  const midY = (rowIndex(rows, n[1]) + 0.5) * rowH;
  const onsetX = noteX + startU * noteW;
  const crestU = Math.min(0.92, startU + Math.max(0.18, (1 - startU) * 0.45));
  const crestX = noteX + crestU * noteW;
  const crestRow = rowPosition(rows, clamp(n[1] + depth, 0, 127));
  const crestY = Math.min(midY - 6, (crestRow + 0.5) * rowH);
  return (
    `<line class="prPinStem" x1="${crestX.toFixed(1)}" y1="${midY.toFixed(1)}" x2="${crestX.toFixed(1)}" y2="${crestY.toFixed(1)}"/>` +
    `<polygon class="prOnsetPin" data-sculpt="vib-onset" data-note-idx="${idx}" points="${diamondPoints(onsetX, midY, 4.5)}">` +
    `<title>Vibrato onset: drag left/right · right-click to clear</title></polygon>` +
    `<circle class="prCrestPin" data-sculpt="vib-crest" data-note-idx="${idx}" cx="${crestX.toFixed(1)}" cy="${crestY.toFixed(1)}" r="4.5">` +
    `<title>Vibrato depth &amp; rate: drag up/down &amp; left/right · right-click to clear</title></circle>`
  );
}

function trillPinsMarkup(
  idx: number,
  n: Note,
  tri: TrillSpec,
  noteX: number,
  noteW: number,
  rows: number[],
  rowH: number
): string {
  const [interval, , startU] = tri;
  const midY = (rowIndex(rows, n[1]) + 0.5) * rowH;
  const onsetX = noteX + startU * noteW;
  const targetU = Math.min(0.92, startU + Math.max(0.2, (1 - startU) * 0.5));
  const targetX = noteX + targetU * noteW;
  const targetY = (rowPosition(rows, clamp(n[1] + interval, 0, 127)) + 0.5) * rowH;
  return (
    `<line class="prPinStem trill" x1="${targetX.toFixed(1)}" y1="${midY.toFixed(1)}" x2="${targetX.toFixed(1)}" y2="${targetY.toFixed(1)}"/>` +
    `<polygon class="prOnsetPin trill" data-sculpt="trill-onset" data-note-idx="${idx}" points="${diamondPoints(onsetX, midY, 4.5)}">` +
    `<title>Trill onset: drag left/right · right-click to clear</title></polygon>` +
    `<rect class="prTrillPin" data-sculpt="trill-target" data-note-idx="${idx}" x="${(targetX - 4).toFixed(1)}" y="${(targetY - 4).toFixed(1)}" width="8" height="8" rx="1.5">` +
    `<title>Trill pitch &amp; speed: drag up/down &amp; left/right · right-click to clear</title></rect>`
  );
}

function noteGateFraction(m: Record<string, unknown>): number {
  if (typeof m.gate === "number") return clamp(m.gate, 0.15, 1);
  return m.staccato ? 0.45 : 0.94;
}

function notePerimeterGripsMarkup(
  idx: number,
  n: Note,
  noteX: number,
  noteW: number,
  noteTop: number,
  rowH: number,
  active: boolean
): string {
  const m = n[4] || {};
  const gateX = noteX + clamp(noteGateFraction(m), 0.15, 0.96) * noteW;
  const botY = noteTop + rowH - 1.5;
  const slurX = noteX + Math.max(6, noteW - 3);
  const slurY = noteTop + 1.5;
  const slurCls = m.slur ? "prSlurDot active" : "prSlurDot";
  const gateCls = m.staccato || typeof m.gate === "number" ? "prGateTick trimmed" : "prGateTick";
  const cls = active ? "prNoteGrip active" : "prNoteGrip";
  return (
    `<g class="${cls}" data-grip-idx="${idx}">` +
    `<circle class="${slurCls}" data-sculpt="slur-dot" data-note-idx="${idx}" cx="${slurX.toFixed(1)}" cy="${slurY.toFixed(1)}" r="3.6">` +
    `<title>Slur: drag onto a later note · click to toggle · right-click to clear</title></circle>` +
    `<line class="${gateCls}" data-sculpt="gate-tick" data-note-idx="${idx}" x1="${gateX.toFixed(1)}" y1="${(botY - 4.5).toFixed(1)}" x2="${gateX.toFixed(1)}" y2="${(botY + 2).toFixed(1)}"/>` +
    `<rect class="prGateHit" data-sculpt="gate-tick" data-note-idx="${idx}" x="${(gateX - 6).toFixed(1)}" y="${(botY - 6).toFixed(1)}" width="12" height="10">` +
    `<title>Gate / Staccato: drag left to shorten · right-click to reset</title></rect>` +
    "</g>"
  );
}

function noteWavePinsMarkup(
  idx: number,
  n: Note,
  noteX: number,
  noteW: number,
  rows: number[],
  rowH: number,
  active: boolean
): string {
  const m = n[4];
  if (!m || (!m.vibrato && !m.trill)) return "";
  const wCls = active ? "prWavePins active" : "prWavePins";
  const vib = m.vibrato
    ? vibratoPinsMarkup(idx, n, m.vibrato as VibratoSpec, noteX, noteW, rows, rowH)
    : "";
  const tri = m.trill
    ? trillPinsMarkup(idx, n, m.trill as TrillSpec, noteX, noteW, rows, rowH)
    : "";
  return `<g class="${wCls}" data-wave-idx="${idx}">${vib}${tri}</g>`;
}

export function sculptOverlaySvg(
  list: Note[],
  selectedIds: Set<string>,
  rows: number[],
  rowH: number,
  step: number,
  start: number,
  end: number,
  sheetW: number,
  sheetH: number
): string {
  const parts: string[] = [];
  const strum = chordStrumGroupsMarkup(list, selectedIds, rows, rowH, step, start);
  if (strum) parts.push(strum);

  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    const [t, p, d, , m = {}] = n;
    const noteX = (t - start) * step + 1;
    const noteW = Math.max(4, Math.min(end - t, d) * step - 2);
    const noteTop = rowIndex(rows, p) * rowH;
    const active = selectedIds.has(String(m.id ?? ""));
    if (noteW >= 18) {
      parts.push(notePerimeterGripsMarkup(i, n, noteX, noteW, noteTop, rowH, active));
    }
    const pins = noteWavePinsMarkup(i, n, noteX, noteW, rows, rowH, active);
    if (pins) parts.push(pins);
  }
  if (!parts.length) return "";
  return `<svg class="prSculptSvg" width="${sheetW}" height="${sheetH}" aria-hidden="true">${parts.join("")}</svg>`;
}

export function sculptNoteGate(note: Note, frac: number): { gate: number; staccato: boolean } {
  const m = (note[4] ??= {});
  const g = clamp(Math.round(frac * 100) / 100, 0.15, 1);
  if (g >= 0.92) {
    delete m.gate;
    m.staccato = false;
    return { gate: 1, staccato: false };
  }
  m.gate = g;
  m.staccato = g <= 0.55;
  if (m.staccato) {
    m.slur = false;
    m.tie = false;
    delete m.to;
  }
  return { gate: g, staccato: Boolean(m.staccato) };
}

export function sculptVibratoCrest(
  note: Note,
  centerY: number,
  posY: number,
  dx: number,
  initRate: number,
  rowH: number
): VibratoSpec | null {
  const m = (note[4] ??= {});
  const cur = (m.vibrato as VibratoSpec | undefined) ?? [0.4, 5.5, 0];
  const depth = Math.round((Math.abs(centerY - posY) / Math.max(8, rowH)) * 10) / 10;
  if (depth < 0.08) {
    delete m.vibrato;
    return null;
  }
  const rate = clamp(Math.round((initRate + dx / 24) * 2) / 2, 1.5, 14);
  const next: VibratoSpec = [clamp(depth, 0.1, 2.5), rate, cur[2]];
  m.vibrato = next;
  return next;
}

export function sculptTrillTarget(
  note: Note,
  targetPitch: number,
  dx: number,
  initSteps: number
): TrillSpec | null {
  const m = (note[4] ??= {});
  const cur = (m.trill as TrillSpec | undefined) ?? [2, 6, 0];
  const interval = Math.round((targetPitch - note[1]) * 100) / 100;
  if (Math.abs(interval) < 0.05) {
    delete m.trill;
    return null;
  }
  const steps = clamp(Math.round(initSteps + dx / 18), 2, 24);
  const next: TrillSpec = [clamp(interval, -24, 24), steps, cur[2]];
  m.trill = next;
  return next;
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
