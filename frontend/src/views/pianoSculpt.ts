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

function pinHitCircle(
  sculpt: string,
  idx: number,
  cx: number,
  cy: number,
  cursorCls: string,
  title: string
): string {
  return (
    `<circle class="prPinHit ${cursorCls}" data-sculpt="${sculpt}" data-note-idx="${idx}" ` +
    `cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10"><title>${title}</title></circle>`
  );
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
  const noteTop = rowIndex(rows, n[1]) * rowH;
  const midY = noteTop + 0.5 * rowH;
  const onsetX = noteX + startU * noteW;
  const crestU = Math.min(0.92, startU + Math.max(0.18, (1 - startU) * 0.45));
  const crestX = noteX + crestU * noteW;
  const crestRow = rowPosition(rows, clamp(n[1] + depth, 0, 127));
  const crestY = Math.min(noteTop - 3, (crestRow + 0.5) * rowH);
  return (
    `<line class="prPinStem" x1="${crestX.toFixed(1)}" y1="${midY.toFixed(1)}" x2="${crestX.toFixed(1)}" y2="${crestY.toFixed(1)}"/>` +
    `<polygon class="prOnsetPin" points="${diamondPoints(onsetX, midY, 4.5)}"/>` +
    pinHitCircle(
      "vib-onset",
      idx,
      onsetX,
      midY,
      "ew",
      "Vibrato onset: drag left/right · right-click to clear"
    ) +
    `<circle class="prCrestPin" cx="${crestX.toFixed(1)}" cy="${crestY.toFixed(1)}" r="4.5"/>` +
    pinHitCircle(
      "vib-crest",
      idx,
      crestX,
      crestY,
      "move",
      "Vibrato depth &amp; rate · right-click to clear"
    )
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
    `<polygon class="prOnsetPin trill" points="${diamondPoints(onsetX, midY, 4.5)}"/>` +
    pinHitCircle(
      "trill-onset",
      idx,
      onsetX,
      midY,
      "ew",
      "Trill onset: drag left/right · right-click to clear"
    ) +
    `<rect class="prTrillPin" x="${(targetX - 4).toFixed(1)}" y="${(targetY - 4).toFixed(1)}" width="8" height="8" rx="1.5"/>` +
    pinHitCircle(
      "trill-target",
      idx,
      targetX,
      targetY,
      "move",
      "Trill pitch &amp; speed · right-click to clear"
    )
  );
}

function noteGateFraction(m: Record<string, unknown>): number {
  if (typeof m.gate === "number") return clamp(m.gate, 0.15, 1);
  return m.staccato ? 0.45 : 0.94;
}

function edgeGlyph(
  sculpt: string,
  cls: string,
  text: string,
  idx: number,
  x: number,
  y: number,
  cursorCls: string,
  title: string
): string {
  return (
    `<text class="prEdgeGlyph ${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}">${text}</text>` +
    pinHitCircle(sculpt, idx, x, y - 3, cursorCls, title)
  );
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
  const rimY = noteTop - 2;
  const trillX = noteX + 7;
  const vibX = noteX + noteW * 0.5;
  const slurX = noteX + Math.max(16, noteW - 6);
  const gateCls = m.staccato || typeof m.gate === "number" ? "prGateTick trimmed" : "prGateTick";
  const cls = active ? "prNoteGrip active" : "prNoteGrip";
  const vibCls = m.vibrato ? "vib active" : "vib";
  const vibGrip =
    noteW >= 34
      ? edgeGlyph(
          "vib-start",
          vibCls,
          "~",
          idx,
          vibX,
          rimY,
          "move",
          "Vibrato: click to toggle · drag up/down for depth & left/right for rate · right-click to clear"
        )
      : "";
  return (
    `<g class="${cls}" data-grip-idx="${idx}">` +
    edgeGlyph(
      "trill-start",
      m.trill ? "trill active" : "trill",
      "tr",
      idx,
      trillX,
      rimY,
      "cross",
      "Trill: click to toggle · drag up/down to target pitch · right-click to clear"
    ) +
    vibGrip +
    edgeGlyph(
      "slur-dot",
      m.slur ? "slur active" : "slur",
      "⌒",
      idx,
      slurX,
      rimY,
      "cross",
      "Slur: drag onto a later note · click to toggle · right-click to clear"
    ) +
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
  rowH: number,
  initStartU?: number
): VibratoSpec | null {
  const m = (note[4] ??= {});
  const cur = (m.vibrato as VibratoSpec | undefined) ?? [0.4, 5.5, 0];
  const startU = initStartU ?? cur[2];
  const depth = Math.round((Math.abs(centerY - posY) / Math.max(8, rowH)) * 10) / 10;
  if (depth < 0.08) {
    delete m.vibrato;
    return null;
  }
  const rate = clamp(Math.round((initRate + dx / 24) * 2) / 2, 1.5, 14);
  const next: VibratoSpec = [clamp(depth, 0.1, 2.5), rate, startU];
  m.vibrato = next;
  return next;
}

export function sculptTrillTarget(
  note: Note,
  targetPitch: number,
  dx: number,
  initSteps: number,
  initStartU?: number
): TrillSpec | null {
  const m = (note[4] ??= {});
  const cur = (m.trill as TrillSpec | undefined) ?? [2, 6, 0];
  const startU = initStartU ?? cur[2];
  const interval = Math.round((targetPitch - note[1]) * 100) / 100;
  if (Math.abs(interval) < 0.05) {
    delete m.trill;
    return null;
  }
  const steps = clamp(Math.round(initSteps + dx / 18), 2, 24);
  const next: TrillSpec = [clamp(interval, -24, 24), steps, startU];
  m.trill = next;
  return next;
}
