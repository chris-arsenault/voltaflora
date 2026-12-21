import type { Mapping, ModuleNode, Note, Patch, Session } from "../engine/model";
import { clamp, faderLabel } from "../engine/values";
import { strips } from "../library/sketch";
import {
  applyPhraseRamp,
  classifyDynamicsShape,
  dynamicsEndLevel,
  dynamicsPinsOf,
  hasDynamicsContour,
  insertDynamicsPin,
  noteVelocityAt,
  sculptDynamicsEnd,
  sculptDynamicsPin,
  sculptDynamicsStart,
  shiftDynamicsBody,
  type DynamicsPin,
} from "../sequencing/dynamics";

export const DYN_PAD_Y = 6;

export function dynLevelToY(level: number, laneH: number): number {
  const usable = Math.max(8, laneH - DYN_PAD_Y * 2);
  return DYN_PAD_Y + usable * (1 - clamp(level, 0, 1));
}

export function dynYToLevel(y: number, laneH: number): number {
  const usable = Math.max(8, laneH - DYN_PAD_Y * 2);
  return clamp(1 - (y - DYN_PAD_Y) / usable, 0.02, 1);
}

function diamondPoints(cx: number, cy: number, r: number): string {
  return `${cx.toFixed(1)},${(cy - r).toFixed(1)} ${(cx + r).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(cy + r).toFixed(1)} ${(cx - r).toFixed(1)},${cy.toFixed(1)}`;
}

function sampleCurvePoints(n: Note, x0: number, w: number, laneH: number): Array<[number, number]> {
  const [, , , v, m] = n;
  const shaped = hasDynamicsContour(m);
  const steps = shaped ? Math.max(10, Math.min(36, Math.round(w / 6))) : 1;
  const pts: Array<[number, number]> = [];
  for (let s = 0; s <= steps; s++) {
    const u = s / steps;
    const lvl = noteVelocityAt(v, m, u);
    pts.push([x0 + u * w, dynLevelToY(lvl, laneH)]);
  }
  return pts;
}

function ribbonPathsMarkup(
  idx: number,
  pts: ReadonlyArray<[number, number]>,
  laneH: number
): string {
  const first = pts[0];
  const last = pts[pts.length - 1];
  const lineD = pts
    .map(([x, y], k) => `${k === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");
  const fillD = `${lineD} L${last[0].toFixed(1)},${laneH.toFixed(1)} L${first[0].toFixed(1)},${laneH.toFixed(1)} Z`;
  return (
    `<path class="prDynFill" data-dyn="body" data-note-idx="${idx}" d="${fillD}"/>` +
    `<path class="prDynCurve" d="${lineD}"/>` +
    `<path class="prDynRim" data-dyn="rim" data-note-idx="${idx}" d="${lineD}">` +
    `<title>Drag top edge to shape swell or dip · right-drag for crescendo/decrescendo</title></path>`
  );
}

function noteDynPinsMarkup(idx: number, n: Note, x0: number, w: number, laneH: number): string {
  const startY = dynLevelToY(n[3], laneH);
  const endY = dynLevelToY(dynamicsEndLevel(n), laneH);
  const pins = dynamicsPinsOf(n);
  const midPins = pins
    .map(([u, lvl], pinIdx) => {
      if (u >= 0.96) return "";
      const px = x0 + u * w;
      const py = dynLevelToY(lvl, laneH);
      return (
        `<polygon class="prDynPin mid" data-dyn="pin" data-note-idx="${idx}" data-pin-idx="${pinIdx}" ` +
        `points="${diamondPoints(px, py, 4.6)}">` +
        `<title>Drag to shape swell/accent · right-click to remove pin</title></polygon>`
      );
    })
    .join("");
  const endX = x0 + w;
  const endPin =
    w >= 14
      ? `<circle class="prDynPin end" data-dyn="end" data-note-idx="${idx}" cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="4.1">` +
        `<title>End level: drag up for crescendo, down for decrescendo · right-click to flatten</title></circle>`
      : "";
  return (
    `<g class="prDynPins">` +
    `<circle class="prDynPin start" data-dyn="start" data-note-idx="${idx}" cx="${x0.toFixed(1)}" cy="${startY.toFixed(1)}" r="4.1">` +
    `<title>Start velocity: drag up/down · double-click ribbon for shaped accent</title></circle>` +
    midPins +
    endPin +
    "</g>"
  );
}

function dynNoteMarkup(
  idx: number,
  n: Note,
  col: string,
  picked: boolean,
  start: number,
  end: number,
  step: number,
  h: number
): string {
  const [t, , d, v, m = {}] = n;
  const x0 = (t - start) * step + 1;
  const w = Math.max(8, Math.min(end - t, d) * step - 2);
  const shaped = hasDynamicsContour(m);
  const shapeInfo = classifyDynamicsShape(v, dynamicsPinsOf(n), Boolean(m.accent));
  const pts = sampleCurvePoints(n, x0, w, h);
  const badge =
    shapeInfo.badge && w >= 22
      ? `<text class="prDynBadge" x="${(x0 + 5).toFixed(1)}" y="${(h - 5).toFixed(1)}">${shapeInfo.badge}</text>`
      : "";
  const cls = ["prDynNote", shaped && "shaped", m.accent && "accent", picked && "picked"]
    .filter(Boolean)
    .join(" ");
  return (
    `<g class="${cls}" data-stem="${idx}" data-dyn-idx="${idx}" style="--tone:${col}">` +
    ribbonPathsMarkup(idx, pts, h) +
    badge +
    noteDynPinsMarkup(idx, n, x0, w, h) +
    "</g>"
  );
}

export function dynamicsLaneSvg(
  list: Note[],
  selectedIds: Set<string>,
  colors: readonly string[],
  start: number,
  end: number,
  step: number,
  sheetW: number,
  laneH: number
): string {
  const h = Math.max(44, Math.round(laneH));
  const groups: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    const m = n[4] || {};
    const picked = selectedIds.has(String(m.id ?? ""));
    const col = picked ? "#ffd186" : colors[(Number(m.voice) || 1) - 1] || colors[0];
    groups.push(dynNoteMarkup(i, n, col, picked, start, end, step, h));
  }
  return `<svg class="prDynSvg" width="${sheetW}" height="${h}" viewBox="0 0 ${sheetW} ${h}" aria-hidden="true">${groups.join("")}</svg>`;
}

export function phraseRampSvg(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  sheetW: number,
  laneH: number
): string {
  const h = Math.max(44, Math.round(laneH));
  return (
    `<svg class="prDynRampSvg" width="${sheetW}" height="${h}" viewBox="0 0 ${sheetW} ${h}" aria-hidden="true">` +
    `<line class="prDynRampLine" x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>` +
    `<circle class="prDynRampDot" cx="${x0.toFixed(1)}" cy="${y0.toFixed(1)}" r="4"/>` +
    `<circle class="prDynRampDot" cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="4"/>` +
    "</svg>"
  );
}

const VEL_VOL_SOURCES = new Set(["note.Velocity", "note.Volume"]);

function isVolumeDest(dest: string, nodes: readonly ModuleNode[]): boolean {
  const [id, param] = dest.split(".");
  const node = nodes.find((n) => n.id === id);
  if (!node) return false;
  if (node.t === "vca") return param === "Level" || param === "CV";
  if (node.t === "envvca") return param === "Level" || param === "Vel";
  if (node.t === "out") return param === "Level" || param === "Gain";
  return false;
}

export function hasVelocityVolumePatch(inst: Patch | undefined): boolean {
  if (!inst) return false;
  const nodes = inst.nodes || [];
  const hasMod = (inst.mods || []).some(
    (m: Mapping) => VEL_VOL_SOURCES.has(m.src) && isVolumeDest(m.dest, nodes)
  );
  if (hasMod) return true;
  return (inst.wires || []).some(
    ([src, dst]) => VEL_VOL_SOURCES.has(src) && isVolumeDest(dst, nodes)
  );
}

function findVolumeTargetNode(nodes: readonly ModuleNode[]): ModuleNode | undefined {
  return (
    nodes.find((n) => n.t === "envvca") ||
    nodes.find((n) => n.t === "vca") ||
    nodes.find((n) => n.t === "out")
  );
}

export function toggleVelocityVolumePatch(inst: Patch): boolean {
  const nodes = inst.nodes || [];
  if (hasVelocityVolumePatch(inst)) {
    inst.mods = (inst.mods || []).filter(
      (m: Mapping) => !(VEL_VOL_SOURCES.has(m.src) && isVolumeDest(m.dest, nodes))
    );
    inst.wires = (inst.wires || []).filter(
      ([src, dst]) => !(VEL_VOL_SOURCES.has(src) && isVolumeDest(dst, nodes))
    );
    return false;
  }
  const target = findVolumeTargetNode(nodes);
  if (!target) return false;
  if (target.t === "envvca") {
    inst.wires.push(["note.Volume", `${target.id}.Vel`]);
    if (Number(target.p.VelAmt) < 0.35) target.p.VelAmt = 0.7;
    return true;
  }
  const dest = `${target.id}.Level`;
  if (Number(target.p.Level) > 0.65) target.p.Level = 0.45;
  inst.mods.push({ src: "note.Volume", dest, depth: 0.55, curve: 1 });
  return true;
}

export function stripVolKey(instIndex: number): string {
  return instIndex > 0 ? `Inst${instIndex + 1}Vol` : "MainVol";
}

export function readInstrumentVolume(rootSession: Session | undefined, instIndex: number): number {
  const strip = rootSession ? strips(rootSession) : undefined;
  const val = strip?.p?.[stripVolKey(instIndex)];
  return typeof val === "number" && Number.isFinite(val) ? clamp(val, 0, 1) : 0.78;
}

export function writeInstrumentVolume(
  rootSession: Session | undefined,
  instIndex: number,
  val: number
): string {
  const clamped = clamp(val, 0, 1);
  const strip = rootSession ? strips(rootSession) : undefined;
  if (strip) strip.p[stripVolKey(instIndex)] = clamped;
  return faderLabel(clamped);
}

export function formatDynSummary(
  note: Note,
  pitchLabel: string
): { status: string; short: string } {
  const startPct = Math.round(note[3] * 100);
  const endPct = Math.round(dynamicsEndLevel(note) * 100);
  const info = classifyDynamicsShape(note[3], dynamicsPinsOf(note), Boolean(note[4]?.accent));
  if (!info.label) {
    return { status: `${pitchLabel} · Vel ${startPct}%`, short: `${startPct}%` };
  }
  const span = startPct === endPct ? `${startPct}%` : `${startPct}%→${endPct}%`;
  return {
    status: `${pitchLabel} · ${info.label} ${info.badge} · ${span}`,
    short: `${info.badge} ${endPct}%`,
  };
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
}

function shiftDynGroup(ctx: DynDragContext, curY: number, laneH: number): void {
  if (!ctx.group || !ctx.baseBefore || !ctx.pinsBefore) return;
  const delta = ((ctx.startY ?? curY) - curY) / Math.max(36, laneH - DYN_PAD_Y * 2);
  ctx.group.forEach((n, i) => shiftDynamicsBody(n, ctx.baseBefore![i], ctx.pinsBefore![i], delta));
}

function applyNoteDynDrag(
  ctx: DynDragContext,
  note: Note,
  u: number,
  lvl: number,
  curY: number,
  laneH: number
): void {
  if (ctx.kind === "dyn-start") sculptDynamicsStart(note, lvl);
  else if (ctx.kind === "dyn-end" || ctx.kind === "dyn-ramp-note") sculptDynamicsEnd(note, lvl);
  else if (ctx.kind === "dyn-rim") {
    const res = insertDynamicsPin(note, u, lvl);
    ctx.kind = "dyn-pin";
    ctx.pinIdx = res.pinIndex;
  } else if (ctx.kind === "dyn-pin") sculptDynamicsPin(note, ctx.pinIdx ?? 0, u, lvl);
  else if (ctx.kind === "dyn-body") shiftDynGroup(ctx, curY, laneH);
}

export function applyDynDrag(
  ctx: DynDragContext,
  noteTime: number,
  lvl: number,
  curX: number,
  curY: number,
  laneH: number,
  pitchLabel: string
): { status: string; short: string; phraseLine?: [number, number, number, number] } {
  if (ctx.kind === "dyn-phrase") {
    const t0 = ctx.startT ?? noteTime;
    const v0 = ctx.startLvl ?? lvl;
    const count = applyPhraseRamp(ctx.list, t0, v0, noteTime, lvl);
    const dir = lvl >= v0 ? "Crescendo <" : "Decrescendo >";
    const span = `${Math.round(v0 * 100)}%→${Math.round(lvl * 100)}%`;
    return {
      status: `Phrase ${dir} · ${count} notes · ${span}`,
      short: span,
      phraseLine: [ctx.startX ?? curX, ctx.startY ?? curY, curX, curY],
    };
  }
  const note = ctx.note;
  if (!note) return { status: "", short: "" };
  const u = clamp((noteTime - note[0]) / Math.max(1 / 240, note[2]), 0.04, 0.96);
  applyNoteDynDrag(ctx, note, u, lvl, curY, laneH);
  return formatDynSummary(note, pitchLabel);
}
