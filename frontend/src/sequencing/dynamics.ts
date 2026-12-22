import type { Note } from "../engine/model";
import { clamp } from "../engine/values";

export type DynamicsPin = [u: number, level: number];

const round2 = (x: number) => Math.round(x * 100) / 100;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

function validDynamicsPin(p: unknown, prevU: number): number {
  if (!Array.isArray(p) || p.length !== 2) return -1;
  const [u, lvl] = p;
  if (!Number.isFinite(u) || !Number.isFinite(lvl)) return -1;
  return u > prevU && u <= 1 && lvl >= 0 && lvl <= 1 ? (u as number) : -1;
}

export function validDynamics(pins: unknown): pins is DynamicsPin[] {
  if (!Array.isArray(pins) || pins.length === 0 || pins.length > 64) return false;
  let prevU = 0;
  for (const p of pins) {
    const nextU = validDynamicsPin(p, prevU);
    if (nextU < 0) return false;
    prevU = nextU;
  }
  return true;
}

export function hasDynamicsContour(mark: Record<string, unknown> | undefined): boolean {
  return Array.isArray(mark?.dynamics) && mark.dynamics.length > 0;
}

export function dynamicsAt(
  baseVel: number,
  pins: readonly DynamicsPin[] | undefined,
  u: number
): number {
  const start = clamp(baseVel, 0, 1);
  if (!pins || pins.length === 0) return start;
  const clampedU = clamp(u, 0, 1);
  let x0 = 0;
  let y0 = start;
  for (const [x1, y1] of pins) {
    if (clampedU <= x1) {
      const span = Math.max(1e-6, x1 - x0);
      const t = clamp((clampedU - x0) / span, 0, 1);
      const s = t * t * (3 - 2 * t);
      return clamp(y0 + (y1 - y0) * s, 0, 1);
    }
    x0 = x1;
    y0 = y1;
  }
  return clamp(y0, 0, 1);
}

export function noteVelocityAt(
  baseVel: number,
  mark: Record<string, unknown> | undefined,
  u: number
): number {
  if (!hasDynamicsContour(mark)) return clamp(baseVel, 0, 1);
  return dynamicsAt(baseVel, mark!.dynamics as DynamicsPin[], u);
}

export function dynamicsPinsOf(note: Note): DynamicsPin[] {
  const raw = note[4]?.dynamics;
  if (!Array.isArray(raw)) return [];
  return (raw as DynamicsPin[]).map(([u, y]) => [u, y]);
}

export function dynamicsEndLevel(note: Note): number {
  const pins = dynamicsPinsOf(note);
  return pins.length ? pins[pins.length - 1][1] : note[3];
}

function normalizePins(baseVel: number, pins: DynamicsPin[]): DynamicsPin[] | null {
  const cleaned = pins
    .map(([u, y]): DynamicsPin => [clamp(round2(u), 0.04, 1), clamp(round3(y), 0.02, 1)])
    .sort((a, b) => a[0] - b[0]);
  const deduped: DynamicsPin[] = [];
  for (const p of cleaned) {
    if (deduped.length && p[0] - deduped[deduped.length - 1][0] < 0.03) {
      deduped[deduped.length - 1] = p;
    } else {
      deduped.push(p);
    }
  }
  if (!deduped.length) return null;
  if (deduped.length === 1 && Math.abs(deduped[0][1] - baseVel) < 0.02) return null;
  return deduped;
}

function writePins(note: Note, pins: DynamicsPin[] | null): DynamicsPin[] | null {
  const m = (note[4] ??= {});
  if (!pins || !pins.length) {
    delete m.dynamics;
    return null;
  }
  m.dynamics = pins;
  return pins;
}

export function sculptDynamicsEnd(note: Note, endLevel: number): DynamicsPin[] | null {
  const lvl = clamp(round3(endLevel), 0.02, 1);
  const interior = dynamicsPinsOf(note).filter(([u]) => u < 0.96);
  const next = normalizePins(note[3], [...interior, [1, lvl]]);
  return writePins(note, next);
}

export function sculptDynamicsStart(note: Note, startLevel: number): DynamicsPin[] | null {
  note[3] = clamp(round3(startLevel), 0.02, 1);
  const pins = dynamicsPinsOf(note);
  if (!pins.length) return null;
  return writePins(note, normalizePins(note[3], pins));
}

export function sculptDynamicsPin(
  note: Note,
  pinIdx: number,
  u: number,
  level: number
): DynamicsPin[] | null {
  const pins = dynamicsPinsOf(note);
  if (pinIdx < 0 || pinIdx >= pins.length) return pins.length ? pins : null;
  const lvl = clamp(round3(level), 0.02, 1);
  const isTail = pinIdx === pins.length - 1 && pins[pinIdx][0] >= 0.96;
  if (isTail) {
    pins[pinIdx] = [1, lvl];
  } else {
    const lo = pinIdx > 0 ? pins[pinIdx - 1][0] + 0.04 : 0.06;
    const hi = pinIdx + 1 < pins.length ? pins[pinIdx + 1][0] - 0.04 : 0.94;
    pins[pinIdx] = [clamp(round2(u), lo, Math.max(lo, hi)), lvl];
  }
  return writePins(note, normalizePins(note[3], pins));
}

export function insertDynamicsPin(
  note: Note,
  u: number,
  level: number
): { pins: DynamicsPin[]; pinIndex: number } {
  const targetU = clamp(round2(u), 0.06, 0.94);
  const targetLvl = clamp(round3(level), 0.02, 1);
  const cur = dynamicsPinsOf(note);
  const endLvl = cur.length ? cur[cur.length - 1][1] : note[3];
  const base = cur.some(([x]) => x >= 0.96) ? cur : [...cur, [1, endLvl] as DynamicsPin];
  const near = base.findIndex(([x]) => x < 0.96 && Math.abs(x - targetU) < 0.06);
  if (near >= 0) base[near] = [targetU, targetLvl];
  else base.push([targetU, targetLvl]);
  base.sort((a, b) => a[0] - b[0]);
  const saved = writePins(note, base) ?? base;
  const pinIndex = saved.findIndex(([x]) => Math.abs(x - targetU) < 0.04);
  return { pins: saved, pinIndex: Math.max(0, pinIndex) };
}

export function removeDynamicsPin(note: Note, pinIdx: number): boolean {
  const pins = dynamicsPinsOf(note);
  if (pinIdx < 0 || pinIdx >= pins.length) return false;
  pins.splice(pinIdx, 1);
  writePins(note, normalizePins(note[3], pins));
  return true;
}

export function shiftDynamicsBody(
  note: Note,
  baseBefore: number,
  pinsBefore: readonly DynamicsPin[] | null,
  delta: number
): void {
  note[3] = clamp(round3(baseBefore + delta), 0.02, 1);
  if (!pinsBefore || !pinsBefore.length) return;
  const shifted = pinsBefore.map(([u, y]): DynamicsPin => [u, clamp(round3(y + delta), 0.02, 1)]);
  writePins(note, normalizePins(note[3], shifted));
}

function isShapedAccentCurve(baseVel: number, pins: readonly DynamicsPin[]): boolean {
  return pins.length === 2 && pins[0][0] <= 0.28 && baseVel - pins[0][1] >= 0.08;
}

export function sculptShapedAccent(
  note: Note,
  sustainBase: number,
  peakLevel: number,
  kneeU: number
): void {
  const m = (note[4] ??= {});
  const sustain = clamp(round3(sustainBase), 0.12, 0.88);
  const peak = clamp(round3(Math.max(peakLevel, sustain + 0.1)), 0.25, 1);
  const knee = clamp(round2(kneeU), 0.08, 0.55);
  m.accent = true;
  note[3] = peak;
  m.dynamics = [
    [knee, sustain],
    [1, sustain],
  ];
}

export function clearDynamicsShape(note: Note): boolean {
  const m = note[4];
  if (!m) return false;
  const pins = dynamicsPinsOf(note);
  const hadDyn = pins.length > 0;
  const hadAccent = Boolean(m.accent);
  if (!hadDyn && !hadAccent) return false;
  if (hadAccent && isShapedAccentCurve(note[3], pins)) {
    note[3] = clamp(round3(pins[0][1]), 0.02, 1);
    m.accent = false;
  }
  delete m.dynamics;
  return true;
}

export function toggleShapedAccent(note: Note): boolean {
  const m = (note[4] ??= {});
  const pins = dynamicsPinsOf(note);
  if (m.accent) {
    m.accent = false;
    if (isShapedAccentCurve(note[3], pins)) {
      note[3] = clamp(round3(pins[0][1]), 0.02, 1);
      delete m.dynamics;
    }
    return false;
  }
  const base = clamp(note[3], 0.12, 1);
  const peak = clamp(round3(Math.max(base + 0.22, 0.92)), 0.25, 1);
  const sustain = clamp(round3(Math.min(base, peak - 0.16)), 0.12, 0.84);
  m.accent = true;
  note[3] = peak;
  m.dynamics = [
    [0.2, sustain],
    [1, sustain],
  ];
  return true;
}

export function applyPhraseRamp(
  list: Note[],
  t0: number,
  v0: number,
  t1: number,
  v1: number,
  steppedOnly = false
): number {
  const leftT = Math.min(t0, t1);
  const rightT = Math.max(t0, t1);
  const leftV = t0 <= t1 ? v0 : v1;
  const rightV = t0 <= t1 ? v1 : v0;
  const span = Math.max(1e-4, rightT - leftT);
  const atTime = (t: number) => {
    const f = clamp((t - leftT) / span, 0, 1);
    return clamp(round3(leftV + (rightV - leftV) * f), 0.02, 1);
  };
  let touched = 0;
  for (const n of list) {
    const noteStart = n[0];
    const noteEnd = n[0] + n[2];
    if (noteEnd < leftT || noteStart > rightT) continue;
    const sv = atTime(noteStart);
    const ev = atTime(noteEnd);
    n[3] = sv;
    const shape = !steppedOnly && Math.abs(ev - sv) >= 0.03 ? ([[1, ev]] as DynamicsPin[]) : null;
    writePins(n, shape);
    touched++;
  }
  return touched;
}

function classifyMidShape(
  baseVel: number,
  end: number,
  pins: readonly DynamicsPin[]
): { badge: string; label: string } | null {
  if (pins.length < 2) return null;
  if (pins[0][0] <= 0.28 && baseVel - pins[0][1] >= 0.1) return { badge: "›", label: "Accent" };
  const mids = pins.slice(0, -1).map((p) => p[1]);
  if (Math.max(...mids) > Math.max(baseVel, end) + 0.05) return { badge: "‹›", label: "Swell" };
  if (Math.min(...mids) < Math.min(baseVel, end) - 0.05) return { badge: "›‹", label: "Dip" };
  return null;
}

export interface DynDragContext {
  kind: string;
  list: Note[];
  note?: Note;
  group?: Note[];
  baseBefore?: number[];
  pinsBefore?: Array<DynamicsPin[] | null>;
  pinIdx?: number;
  startT?: number;
  startLvl?: number;
  startX?: number;
  startY?: number;
  noteX?: number;
  steppedOnly?: boolean;
}

export function formatDynSummary(
  note: Note,
  pitchLabel: string
): { status: string; short: string } {
  const startPct = Math.round(note[3] * 100);
  const endPct = Math.round(dynamicsEndLevel(note) * 100);
  const info = classifyDynamicsShape(note[3], dynamicsPinsOf(note), Boolean(note[4]?.accent));
  if (!info.label) {
    return {
      status: `${pitchLabel} · Vel ${startPct}% · drag ↕ level · drag → crescendo/decrescendo`,
      short: `${startPct}%`,
    };
  }
  const span = startPct === endPct ? `${startPct}%` : `${startPct}%→${endPct}%`;
  return {
    status: `${pitchLabel} · ${info.label} ${info.badge} · ${span} · right-click to reset`,
    short: `${info.badge} ${endPct}%`,
  };
}

function shiftDynGroup(ctx: DynDragContext, curY: number, laneH: number, padY: number): void {
  if (!ctx.group || !ctx.baseBefore || !ctx.pinsBefore) return;
  const delta = ((ctx.startY ?? curY) - curY) / Math.max(36, laneH - padY * 2);
  ctx.group.forEach((n, i) => shiftDynamicsBody(n, ctx.baseBefore![i], ctx.pinsBefore![i], delta));
}

function applyStemDrag(ctx: DynDragContext, note: Note, lvl: number, curX: number): void {
  const dx = curX - (ctx.startX ?? curX);
  if (dx > 12) {
    sculptDynamicsEnd(note, lvl);
    return;
  }
  clearDynamicsShape(note);
  if (ctx.group && ctx.baseBefore && ctx.group.length > 1) {
    const delta = lvl - (ctx.baseBefore[0] ?? note[3]);
    ctx.group.forEach((n, i) => {
      n[3] = clamp(round3((ctx.baseBefore![i] ?? n[3]) + delta), 0.02, 1);
    });
  } else {
    note[3] = clamp(round3(lvl), 0.02, 1);
  }
}

function applyEndOrPullDrag(ctx: DynDragContext, note: Note, lvl: number, curX: number): void {
  const originX = ctx.noteX ?? ctx.startX ?? 0;
  if (curX <= originX + 8) {
    clearDynamicsShape(note);
    return;
  }
  sculptDynamicsEnd(note, lvl);
}

function applyShapedPinDrag(
  ctx: DynDragContext,
  note: Note,
  u: number,
  lvl: number,
  curY: number,
  laneH: number,
  padY: number
): void {
  if (ctx.kind === "dyn-start") sculptDynamicsStart(note, lvl);
  else if (ctx.kind === "dyn-accent") {
    const sustain = ctx.baseBefore?.[0] ?? 0.65;
    sculptShapedAccent(note, Math.min(sustain, lvl - 0.12), lvl, clamp(u, 0.08, 0.55));
  } else if (ctx.kind === "dyn-bend") {
    const res = insertDynamicsPin(note, u, lvl);
    ctx.kind = "dyn-pin";
    ctx.pinIdx = res.pinIndex;
  } else if (ctx.kind === "dyn-pin") sculptDynamicsPin(note, ctx.pinIdx ?? 0, u, lvl);
  else if (ctx.kind === "dyn-body") shiftDynGroup(ctx, curY, laneH, padY);
}

function applyPhraseDrag(
  ctx: DynDragContext,
  noteTime: number,
  lvl: number,
  curX: number,
  curY: number
): { status: string; short: string; phraseLine: [number, number, number, number] } {
  const t0 = ctx.startT ?? noteTime;
  const v0 = ctx.startLvl ?? lvl;
  const count = applyPhraseRamp(ctx.list, t0, v0, noteTime, lvl, Boolean(ctx.steppedOnly));
  const dir = lvl >= v0 ? "Crescendo <" : "Decrescendo >";
  const span = `${Math.round(v0 * 100)}%→${Math.round(lvl * 100)}%`;
  return {
    status: `Phrase ${dir} · ${count} notes · ${span}`,
    short: span,
    phraseLine: [ctx.startX ?? curX, ctx.startY ?? curY, curX, curY],
  };
}

export function applyDynDrag(
  ctx: DynDragContext,
  noteTime: number,
  lvl: number,
  curX: number,
  curY: number,
  laneH: number,
  pitchLabel: string,
  padY = 8
): { status: string; short: string; phraseLine?: [number, number, number, number] } {
  if (ctx.kind === "dyn-phrase") return applyPhraseDrag(ctx, noteTime, lvl, curX, curY);
  const note = ctx.note;
  if (!note) return { status: "", short: "" };
  const u = clamp((noteTime - note[0]) / Math.max(1 / 240, note[2]), 0.06, 0.94);
  if (ctx.kind === "dyn-stem") applyStemDrag(ctx, note, lvl, curX);
  else if (ctx.kind === "dyn-pull" || ctx.kind === "dyn-end")
    applyEndOrPullDrag(ctx, note, lvl, curX);
  else applyShapedPinDrag(ctx, note, u, lvl, curY, laneH, padY);
  return formatDynSummary(note, pitchLabel);
}

export function classifyDynamicsShape(
  baseVel: number,
  pins: readonly DynamicsPin[] | undefined,
  accent = false
): { badge: string; label: string } {
  if (!pins || !pins.length) {
    return accent ? { badge: "›", label: "Accent" } : { badge: "", label: "" };
  }
  const end = pins[pins.length - 1][1];
  const mid = classifyMidShape(baseVel, end, pins);
  if (mid) return mid;
  if (end > baseVel + 0.03) return { badge: "<", label: "Crescendo" };
  if (end < baseVel - 0.03) return { badge: ">", label: "Decrescendo" };
  return { badge: "~", label: "Shaped" };
}
