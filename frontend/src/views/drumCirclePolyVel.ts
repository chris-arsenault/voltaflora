import { clamp } from "../engine/values";
import { knobDrag, type ValueDrag } from "../components/valueControl";
import { count } from "../sequencing/rhythm";
import { rowSpan } from "../sequencing/drumPatterns";
import {
  applyEuclideanAccents,
  applyEveryNthSoft,
  brushRadiusToVelocity,
  depthToGhostVel,
  inferAccentCount,
  pinchEdgeVelocities,
  scalePolygonVelocities,
} from "../sequencing/euclideanDynamics";
import { CIRCLE_CX, CIRCLE_CY, CLOCK_RADIUS, closestHitIndex, pointRadius } from "./drumCircleGeom";
import { circleStageSvg, type PolyVisualState } from "./drumCircleSvg";
import { setTransientAccentHud } from "./drumCircleOverlays";
import type { DrumLaneCopy } from "./drumSculptMath";
import { clientToSvg, releasePointerCap, type CircleGestureHost } from "./drumCircleDrag";

type PolyDrag =
  | {
      kind: "accentSteer";
      lane: number;
      lenTicks: number;
      id: number;
      x: number;
      y: number;
      dragged: boolean;
      orig: DrumLaneCopy;
      data: DrumLaneCopy;
    }
  | {
      kind: "scale";
      lane: number;
      lenTicks: number;
      id: number;
      knob: ValueDrag;
      changed: boolean;
      orig: DrumLaneCopy;
      data: DrumLaneCopy;
    }
  | {
      kind: "edgePinch";
      lane: number;
      tickA: number;
      tickB: number;
      weightA: number;
      ringR: number;
      id: number;
      x: number;
      y: number;
      dragged: boolean;
      orig: DrumLaneCopy;
      data: DrumLaneCopy;
    };

interface PadPolyMemory {
  everyPhase: 0 | 1 | 2;
  accentCount: number | null;
  accentRot: number;
  depth: number;
}

// Persistent across drumEditor DOM remounts so scroll, drag, and double-click share one model.
const sharedMem = new Map<number, PadPolyMemory>();
let sharedWheelAccum = 0;
let sharedLastWheelAt = 0;

export function resetCirclePolyMemory(): void {
  sharedMem.clear();
  sharedWheelAccum = 0;
  sharedLastWheelAt = 0;
}

function consumeWheelDirection(deltaY: number): -1 | 0 | 1 {
  const now = Date.now();
  if (now - sharedLastWheelAt < 65) return 0;
  sharedWheelAccum += deltaY;
  if (Math.abs(sharedWheelAccum) < 42) return 0;
  const dir = sharedWheelAccum < 0 ? 1 : -1;
  sharedWheelAccum = 0;
  sharedLastWheelAt = now;
  return dir;
}

export class DrumCirclePolyVelController {
  private drag: PolyDrag | null = null;

  constructor(private readonly host: CircleGestureHost) {}

  busy(): boolean {
    return this.drag !== null;
  }

  private memoryFor(lane: number): PadPolyMemory {
    let m = sharedMem.get(lane);
    if (!m) {
      m = { everyPhase: 0, accentCount: null, accentRot: 0, depth: 0.78 };
      sharedMem.set(lane, m);
    }
    return m;
  }

  private laneLen(lane: number): number {
    return rowSpan(this.host.g.drums[lane], count(this.host.g)) * 6;
  }

  private preview(
    lane: number,
    data: DrumLaneCopy,
    hubTag?: string,
    polyVisual?: PolyVisualState
  ): void {
    this.host.stage.innerHTML = circleStageSvg({
      g: this.host.g,
      bar: this.host.bar,
      selectedLane: this.host.getLane(),
      selectedTick: this.host.getTick(),
      colors: this.host.colors,
      padLabel: (i) => this.host.getPadName(i),
      overrideLane: { lane, data },
      hubTag,
      polyVisual,
    });
    this.host.syncStatus(data);
  }

  private startPolyInterior(el: HTMLElement, e: PointerEvent): boolean {
    const lane = Number(el.dataset.cpoly);
    const lenTicks = this.laneLen(lane);
    const orig = this.host.getLaneCopy(lane);
    if (e.button === 2) {
      e.preventDefault();
      this.host.panel.setPointerCapture(e.pointerId);
      this.drag = {
        kind: "scale",
        lane,
        lenTicks,
        id: e.pointerId,
        knob: knobDrag(e, 1, { min: 0.15, max: 1.85, span: 1.5 }),
        changed: false,
        orig,
        data: orig,
      };
      return true;
    }
    if (e.button !== 0) return false;
    e.preventDefault();
    this.drag = {
      kind: "accentSteer",
      lane,
      lenTicks,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      dragged: false,
      orig,
      data: orig,
    };
    return true;
  }

  private startEdgePinch(el: HTMLElement, e: PointerEvent): boolean {
    if (e.button !== 0) return false;
    e.preventDefault();
    const lane = Number(el.dataset.cedge);
    const tickA = Number(el.dataset.ta);
    const tickB = Number(el.dataset.tb);
    const ringEl = el.closest("[data-cring]") as SVGGElement | null;
    const ringR = Number(ringEl?.dataset.radius ?? 160);
    const pt = clientToSvg(this.host.stage, e.clientX, e.clientY);
    const x1 = Number(el.getAttribute("x1") ?? 0);
    const y1 = Number(el.getAttribute("y1") ?? 0);
    const x2 = Number(el.getAttribute("x2") ?? 0);
    const y2 = Number(el.getAttribute("y2") ?? 0);
    const d1 = Math.hypot(pt.x - x1, pt.y - y1);
    const d2 = Math.hypot(pt.x - x2, pt.y - y2);
    const weightA = d1 + d2 > 0 ? d2 / (d1 + d2) : 0.5;
    this.host.selectLaneTick(lane, tickA);
    const orig = this.host.getLaneCopy(lane);
    this.drag = {
      kind: "edgePinch",
      lane,
      tickA,
      tickB,
      weightA,
      ringR,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      dragged: false,
      orig,
      data: orig,
    };
    return true;
  }

  private selectLane(lane: number): boolean {
    const data = this.host.getLaneCopy(lane);
    this.host.selectLaneTick(lane, data.hits[0] ?? 0);
    this.host.refresh();
    return true;
  }

  onPointerDown(e: PointerEvent): boolean {
    const target = e.target as HTMLElement | null;
    if (!target) return false;
    const selEl = target.closest("[data-cselect]") as HTMLElement | null;
    if (selEl && e.button === 0) {
      e.preventDefault();
      return this.selectLane(Number(selEl.dataset.cselect));
    }
    const poly = target.closest("[data-cpoly]") as HTMLElement | null;
    if (poly) return this.startPolyInterior(poly, e);
    const edge = target.closest("[data-cedge]") as HTMLElement | null;
    if (edge && e.button === 0) {
      const lane = Number(edge.dataset.cedge);
      if (lane !== this.host.getLane()) {
        e.preventDefault();
        return this.selectLane(lane);
      }
      return this.startEdgePinch(edge, e);
    }
    return false;
  }

  /**
   * Unified Euclidean Accent Steering:
   * - Angle rotates the `k` Euclidean accents so the primary accent follows the cursor.
   * - Distance from center continuously sets ghost-note depth (0% flat near hub -> 100% deep ghosts).
   */
  private moveAccentSteer(d: Extract<PolyDrag, { kind: "accentSteer" }>, e: PointerEvent): void {
    if (!d.dragged && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) {
      d.dragged = true;
      this.host.panel.setPointerCapture(e.pointerId);
    }
    if (!d.dragged) return;
    const inCycle = d.orig.hits.filter((t) => t >= 0 && t < d.lenTicks).sort((a, b) => a - b);
    if (inCycle.length <= 1) return;
    const pt = clientToSvg(this.host.stage, e.clientX, e.clientY);
    const dx = pt.x - CIRCLE_CX;
    const dy = pt.y - CIRCLE_CY;
    const angle = Math.atan2(dy, dx);
    const r = Math.hypot(dx, dy);
    const rawDepth = clamp((r - 48) / (CLOCK_RADIUS - 62), 0, 1);
    const depth = rawDepth < 0.08 ? 0 : rawDepth;
    const mem = this.memoryFor(d.lane);
    const currentK = mem.accentCount ?? inferAccentCount(d.orig, d.lenTicks);
    const k =
      currentK >= inCycle.length
        ? Math.max(1, Math.min(2, Math.floor(inCycle.length / 2)))
        : clamp(currentK, 1, inCycle.length - 1);
    mem.accentCount = k;
    mem.accentRot = closestHitIndex(inCycle, d.lenTicks, angle);
    mem.depth = depth;
    const ghostVel = depthToGhostVel(depth, 124, 24);
    const res = applyEuclideanAccents(d.orig, d.lenTicks, k, mem.accentRot, 124, ghostVel);
    d.data = res.lane;
    const tag =
      depth === 0
        ? `Flat ${inCycle.length}/${inCycle.length}`
        : `${k}/${inCycle.length} +${mem.accentRot} · G${ghostVel}`;
    this.preview(d.lane, d.data, tag, {
      steer: { angle, depth },
      accentTicks: depth === 0 ? [] : res.accentedTicks,
    });
  }

  private moveScale(d: Extract<PolyDrag, { kind: "scale" }>, e: PointerEvent): void {
    const factor = d.knob.move(e);
    d.changed = true;
    d.data = scalePolygonVelocities(d.orig, d.lenTicks, factor);
    this.preview(d.lane, d.data, `Vel ×${Math.round(factor * 100)}%`);
  }

  private moveEdgePinch(d: Extract<PolyDrag, { kind: "edgePinch" }>, e: PointerEvent): void {
    if (!d.dragged && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) {
      d.dragged = true;
      this.host.panel.setPointerCapture(e.pointerId);
    }
    if (!d.dragged) return;
    const pt = clientToSvg(this.host.stage, e.clientX, e.clientY);
    const vel = brushRadiusToVelocity(pointRadius(pt.x, pt.y), 52, Math.max(96, d.ringR + 12));
    d.data = pinchEdgeVelocities(d.orig, d.tickA, d.tickB, d.weightA, vel);
    const v127 = Math.round(vel * 127);
    this.preview(d.lane, d.data, v127 <= 68 ? `Edge · Vel ${v127} Ghost` : `Edge · Vel ${v127}`);
  }

  onPointerMove(e: PointerEvent): boolean {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return false;
    if (d.kind === "accentSteer") this.moveAccentSteer(d, e);
    else if (d.kind === "scale") this.moveScale(d, e);
    else this.moveEdgePinch(d, e);
    return true;
  }

  onPointerUp(e: PointerEvent): boolean {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return false;
    this.drag = null;
    releasePointerCap(this.host.panel, e.pointerId);
    const changed = d.kind === "scale" ? d.changed : d.dragged;
    if (changed) this.host.commitLane(d.lane, d.data, false);
    return true;
  }

  onDoubleClick(e: MouseEvent): boolean {
    const poly = (e.target as Element | null)?.closest("[data-cpoly]") as HTMLElement | null;
    if (!poly) return false;
    const lane = Number(poly.dataset.cpoly);
    const lenTicks = this.laneLen(lane);
    const orig = this.host.getLaneCopy(lane);
    const hitCount = orig.hits.filter((t) => t >= 0 && t < lenTicks).length;
    const mem = this.memoryFor(lane);
    mem.everyPhase = ((mem.everyPhase + 1) % 3) as 0 | 1 | 2;
    const ghostVel = depthToGhostVel(Math.max(0.5, mem.depth), 124, 24);
    let next: DrumLaneCopy;
    if (mem.everyPhase === 0) {
      mem.accentCount = hitCount;
      next = { hits: [...orig.hits], steps: structuredClone(orig.steps || {}) };
      for (const t of next.hits) {
        if (next.steps?.[t]) delete next.steps[t].vel;
      }
    } else {
      mem.accentCount = Math.max(1, Math.floor(hitCount / 2));
      mem.accentRot = mem.everyPhase === 2 ? 1 : 0;
      next = applyEveryNthSoft(orig, lenTicks, 2, 0, 124, ghostVel, mem.everyPhase === 2);
    }
    this.host.commitLane(lane, next, false);
    return true;
  }

  private wheelTargetLane(e: WheelEvent): number | null {
    const target = e.target as Element | null;
    if (!target || target.closest("[data-cvert],[data-ceuc],.dcHalo")) return null;
    const poly = target.closest("[data-cpoly]") as HTMLElement | null;
    if (poly) return Number(poly.dataset.cpoly);
    if (!target.closest(".dcSvg")) return null;
    const lane = this.host.getLane();
    const ringEl = this.host.stage.querySelector(`[data-cring="${lane}"]`) as SVGGElement | null;
    const ringR = Number(ringEl?.dataset.radius ?? 0);
    if (ringR <= 0) return null;
    const pt = clientToSvg(this.host.stage, e.clientX, e.clientY);
    return pointRadius(pt.x, pt.y) <= ringR + 12 ? lane : null;
  }

  onWheel(e: WheelEvent): boolean {
    const lane = this.wheelTargetLane(e);
    if (lane === null) return false;
    e.preventDefault();
    const dir = consumeWheelDirection(e.deltaY);
    if (dir === 0) return true;
    const lenTicks = this.laneLen(lane);
    const orig = this.host.getLaneCopy(lane);
    const hitCount = orig.hits.filter((t) => t >= 0 && t < lenTicks).length;
    if (hitCount <= 1) return true;
    const mem = this.memoryFor(lane);
    const baseCount = mem.accentCount ?? inferAccentCount(orig, lenTicks);
    if (e.shiftKey) {
      mem.accentCount = clamp(baseCount, 1, hitCount);
      mem.accentRot = (((mem.accentRot + dir) % hitCount) + hitCount) % hitCount;
    } else {
      mem.accentCount = clamp(baseCount + dir, 1, hitCount);
    }
    const ghostVel = depthToGhostVel(Math.max(0.35, mem.depth), 124, 24);
    const res = applyEuclideanAccents(
      orig,
      lenTicks,
      mem.accentCount,
      mem.accentRot,
      124,
      ghostVel
    );
    const flat = mem.accentCount >= hitCount;
    const tag = flat
      ? `Flat ${hitCount}/${hitCount}`
      : `Acc ${mem.accentCount}/${hitCount} · +${mem.accentRot}`;
    setTransientAccentHud(lane, flat ? [] : res.accentedTicks, tag, () => this.host.refresh());
    this.host.commitLane(lane, res.lane, false);
    return true;
  }

  cancel(pointerId: number): boolean {
    if (this.drag?.id !== pointerId) return false;
    this.drag = null;
    this.host.refresh();
    return true;
  }
}
