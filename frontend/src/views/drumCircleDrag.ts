import type { Session } from "../engine/model";
import { clamp } from "../engine/values";
import { knobDrag, type ValueDrag } from "../components/valueControl";
import {
  applyEuclideanPattern,
  movePolygonVertex,
  rotatePolygonTicks,
} from "../sequencing/euclidean";
import { CIRCLE_SIZE, pointToFraction, pointToTick } from "./drumCircleGeom";
import {
  cycleStepFlam,
  formatDragTag,
  sculptStepFlam,
  sculptStepNudge,
  sculptStepRatchet,
  toggleStepRatchet,
} from "./drumSculpt";
import { ensureDrumHit, type DrumLaneCopy } from "./drumSculptMath";

export interface CircleGestureHost {
  g: Session;
  bar: number;
  panel: HTMLElement;
  stage: HTMLElement;
  colors: readonly string[];
  getAxis(): string;
  getLane(): number;
  getTick(): number;
  selectLaneTick(lane: number, tick: number): void;
  getLaneCopy(lane: number): DrumLaneCopy;
  getPadName(lane: number): string;
  commitLane(lane: number, data: DrumLaneCopy, audition: boolean): void;
  setDivision(lane: number, division: string): void;
  audition(lane: number, tick: number): void;
  syncStatus(data: DrumLaneCopy): void;
  refresh(): void;
}

export type CircleDrag =
  | {
      kind: "euc";
      lane: number;
      id: number;
      x: number;
      y: number;
      basePulses: number;
      baseRot: number;
      steps: number;
      lenTicks: number;
      stepTicks: number;
      lastPulses: number;
      lastRot: number;
      data: DrumLaneCopy;
      pill: HTMLElement;
    }
  | {
      kind: "vertex";
      lane: number;
      id: number;
      x: number;
      y: number;
      tick: number;
      lenTicks: number;
      stepTicks: number;
      dragged: boolean;
      data: DrumLaneCopy;
    }
  | {
      kind: "edge";
      lane: number;
      id: number;
      startFrac: number;
      steps: number;
      lenTicks: number;
      stepTicks: number;
      lastDelta: number;
      orig: DrumLaneCopy;
      data: DrumLaneCopy;
    }
  | {
      kind: "mod";
      lane: number;
      tick: number;
      id: number;
      axis: string;
      y: number;
      initial: number;
      changed: boolean;
      data: DrumLaneCopy;
    }
  | {
      kind: "sculpt";
      sculpt: string;
      lane: number;
      tick: number;
      id: number;
      x: number;
      y: number;
      dragged: boolean;
      initRep: number;
      initRoll: string;
      initFlam: number;
      initShift: number;
      velDrag?: ValueDrag;
      data: DrumLaneCopy;
    };

export function clientToSvg(
  stage: HTMLElement,
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const svg = stage.querySelector(".dcSvg") as SVGSVGElement | null;
  if (!svg) return { x: CIRCLE_SIZE * 0.5, y: CIRCLE_SIZE * 0.5 };
  const ctm = svg.getScreenCTM?.();
  if (ctm) {
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const local = pt.matrixTransform(ctm.inverse());
    return { x: local.x, y: local.y };
  }
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: CIRCLE_SIZE * 0.5, y: CIRCLE_SIZE * 0.5 };
  return {
    x: ((clientX - rect.left) / rect.width) * CIRCLE_SIZE,
    y: ((clientY - rect.top) / rect.height) * CIRCLE_SIZE,
  };
}

export function releasePointerCap(panel: HTMLElement, id: number): void {
  try {
    if (panel.hasPointerCapture(id)) panel.releasePointerCapture(id);
  } catch {
    // Ignore synthetic events without active pointer capture.
  }
}

export type PreviewFn = (lane: number, data: DrumLaneCopy, hubTag?: string) => void;

export function moveCircleDrag(
  host: CircleGestureHost,
  d: CircleDrag,
  e: PointerEvent,
  preview: PreviewFn
): void {
  if (d.kind === "euc") return moveEucDrag(host, d, e, preview);
  if (d.kind === "vertex") return moveVertexDrag(host, d, e, preview);
  if (d.kind === "edge") return moveEdgeDrag(host, d, e, preview);
  if (d.kind === "mod") return moveModDrag(d, e, preview);
  moveSculptDrag(d, e, preview);
}

function moveEucDrag(
  host: CircleGestureHost,
  d: Extract<CircleDrag, { kind: "euc" }>,
  e: PointerEvent,
  preview: PreviewFn
): void {
  const nextPulses = clamp(Math.round(d.basePulses + (d.y - e.clientY) / 14), 0, d.steps);
  const rotDelta = Math.round((e.clientX - d.x) / 18);
  const nextRot = (((d.baseRot + rotDelta) % d.steps) + d.steps) % d.steps;
  if (nextPulses === d.lastPulses && nextRot === d.lastRot) return;
  d.lastPulses = nextPulses;
  d.lastRot = nextRot;
  d.data = applyEuclideanPattern(
    host.getLaneCopy(d.lane),
    nextPulses,
    d.lenTicks,
    d.stepTicks,
    nextRot
  );
  const countEl = d.pill.querySelector(".dcEucCount");
  if (countEl) countEl.innerHTML = `<b>${nextPulses}</b>/${d.steps}`;
  const rotEl = d.pill.querySelector(".dcEucRot");
  if (rotEl) rotEl.textContent = `+${nextRot}`;
  d.pill.classList.toggle("active", nextPulses > 0);
  d.pill.classList.remove("custom");
  host.selectLaneTick(d.lane, d.data.hits[0] ?? 0);
  preview(d.lane, d.data, `${nextPulses}/${d.steps} · +${nextRot}`);
}

function moveVertexDrag(
  host: CircleGestureHost,
  d: Extract<CircleDrag, { kind: "vertex" }>,
  e: PointerEvent,
  preview: PreviewFn
): void {
  if (!d.dragged && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) {
    d.dragged = true;
    host.panel.setPointerCapture(e.pointerId);
  }
  if (!d.dragged) return;
  const pt = clientToSvg(host.stage, e.clientX, e.clientY);
  const targetTick = pointToTick(pt.x, pt.y, d.lenTicks, d.stepTicks);
  if (targetTick === d.tick) return;
  const res = movePolygonVertex(d.data, d.tick, targetTick, d.lenTicks);
  if (!res.moved) return;
  d.data = res.lane;
  d.tick = targetTick;
  host.selectLaneTick(d.lane, targetTick);
  preview(d.lane, d.data, `Step ${Math.round(targetTick / d.stepTicks) + 1}`);
}

function moveEdgeDrag(
  host: CircleGestureHost,
  d: Extract<CircleDrag, { kind: "edge" }>,
  e: PointerEvent,
  preview: PreviewFn
): void {
  const pt = clientToSvg(host.stage, e.clientX, e.clientY);
  let diff = pointToFraction(pt.x, pt.y) - d.startFrac;
  if (diff > 0.5) diff -= 1;
  if (diff < -0.5) diff += 1;
  const stepDelta = Math.round(diff * d.steps);
  if (stepDelta === d.lastDelta) return;
  d.lastDelta = stepDelta;
  d.data = rotatePolygonTicks(d.orig, stepDelta * d.stepTicks, d.lenTicks);
  host.selectLaneTick(d.lane, d.data.hits[0] ?? 0);
  const sign = stepDelta > 0 ? "+" : "";
  preview(d.lane, d.data, `Rotate ${sign}${stepDelta}`);
}

const MOD_AXES: Record<string, { key: string; min: number; max: number; def: number }> = {
  Velocity: { key: "vel", min: 1 / 127, max: 1, def: 1 },
  Ratchets: { key: "repeat", min: 1, max: 8, def: 1 },
  Nudge: { key: "shift", min: -240, max: 240, def: 0 },
  Chance: { key: "chance", min: 0, max: 100, def: 100 },
};

export function modAxisInitial(
  axisName: string,
  lock: Record<string, unknown> | undefined
): number {
  const spec = MOD_AXES[axisName] ?? MOD_AXES.Velocity;
  const raw = lock?.[spec.key];
  return typeof raw === "number" ? raw : spec.def;
}

function moveModDrag(
  d: Extract<CircleDrag, { kind: "mod" }>,
  e: PointerEvent,
  preview: PreviewFn
): void {
  const spec = MOD_AXES[d.axis] ?? MOD_AXES.Velocity;
  const dy = e.clientY - d.y;
  const raw = clamp(d.initial - (dy * (spec.max - spec.min)) / 120, spec.min, spec.max);
  const val = spec.key === "vel" ? Math.round(raw * 127) / 127 : Math.round(raw);
  const hit = ensureDrumHit(d.data, d.tick);
  hit[spec.key] = val;
  if (val !== d.initial) d.changed = true;
  preview(d.lane, d.data, formatDragTag(d.axis, hit));
}

export function createVelKnobDrag(e: PointerEvent, initialVel01: number): ValueDrag {
  return knobDrag(e, Math.round(clamp(initialVel01, 1 / 127, 1) * 127), { min: 1, max: 127 });
}

function moveSculptDrag(
  d: Extract<CircleDrag, { kind: "sculpt" }>,
  e: PointerEvent,
  preview: PreviewFn
): void {
  const dx = e.clientX - d.x;
  const dy = e.clientY - d.y;
  if (!d.dragged && Math.abs(dx) + Math.abs(dy) > 3) d.dragged = true;
  if (!d.dragged) return;
  const hit = ensureDrumHit(d.data, d.tick);
  if (d.sculpt === "vel" && d.velDrag) {
    const v127 = Math.round(d.velDrag.move(e));
    hit.vel = v127 / 127;
    preview(d.lane, d.data, v127 <= 68 ? `Vel ${v127} · Ghost` : `Vel ${v127}`);
    return;
  }
  if (d.sculpt === "ratchet") sculptStepRatchet(hit, d.initRep, d.initRoll, dy, dx);
  else if (d.sculpt === "flam") sculptStepFlam(hit, d.initFlam, dx);
  else if (d.sculpt === "nudge") sculptStepNudge(hit, d.initShift, dx);
  preview(d.lane, d.data, formatDragTag(d.sculpt, hit));
}

function finishEucDrag(host: CircleGestureHost, d: Extract<CircleDrag, { kind: "euc" }>): void {
  if (d.lastPulses !== d.basePulses || d.lastRot !== d.baseRot) {
    host.commitLane(d.lane, d.data, d.lastPulses > 0);
  } else host.refresh();
}

function finishVertexDrag(
  host: CircleGestureHost,
  d: Extract<CircleDrag, { kind: "vertex" }>
): void {
  if (d.dragged) {
    host.commitLane(d.lane, d.data, true);
    return;
  }
  host.audition(d.lane, d.tick);
  host.refresh();
}

export function finishCircleDrag(host: CircleGestureHost, d: CircleDrag): void {
  if (d.kind === "euc") return finishEucDrag(host, d);
  if (d.kind === "vertex") return finishVertexDrag(host, d);
  if (d.kind === "edge") {
    if (d.lastDelta !== 0) host.commitLane(d.lane, d.data, true);
    return;
  }
  if (d.kind === "mod") {
    if (d.changed) host.commitLane(d.lane, d.data, true);
    else host.refresh();
    return;
  }
  finishSculptDrag(host, d);
}

function finishSculptDrag(
  host: CircleGestureHost,
  d: Extract<CircleDrag, { kind: "sculpt" }>
): void {
  if (!d.dragged) {
    const hit = ensureDrumHit(d.data, d.tick);
    if (d.sculpt === "vel") {
      const cur = typeof hit.vel === "number" ? Math.round(hit.vel * 127) : 127;
      hit.vel = (cur <= 68 ? 124 : 44) / 127;
    } else if (d.sculpt === "ratchet") toggleStepRatchet(hit);
    else if (d.sculpt === "flam") cycleStepFlam(hit);
    else return;
  }
  host.commitLane(d.lane, d.data, true);
}
