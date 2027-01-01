import { clamp } from "../engine/values";
import { count, divisions } from "../sequencing/rhythm";
import { rowSpan } from "../sequencing/drumPatterns";
import {
  applyEuclideanPattern,
  deletePolygonVertex,
  inferEuclidean,
  insertPolygonVertex,
  rotatePolygonTicks,
  setBaseDivision,
  toggleTripletDivision,
} from "../sequencing/euclidean";
import { pointToFraction } from "./drumCircleGeom";
import { circleStageSvg } from "./drumCircleSvg";
import { bindCircleHoverSync } from "./drumCircleOverlays";
import { clearDrumField, cycleStepEvery } from "./drumSculpt";
import { ensureDrumHit, type DrumLaneCopy } from "./drumSculptMath";
import { DrumCirclePolyVelController } from "./drumCirclePolyVel";
import {
  clientToSvg,
  createVelKnobDrag,
  finishCircleDrag,
  modAxisInitial,
  moveCircleDrag,
  releasePointerCap,
  type CircleDrag,
  type CircleGestureHost,
} from "./drumCircleDrag";

export type { CircleGestureHost };

export class DrumCircleController {
  private drag: CircleDrag | null = null;
  private readonly polyVel: DrumCirclePolyVelController;

  constructor(private readonly host: CircleGestureHost) {
    this.polyVel = new DrumCirclePolyVelController(host);
    bindCircleHoverSync(host.panel);
  }

  busy(): boolean {
    return this.drag !== null || this.polyVel.busy();
  }

  private laneMetrics(laneIdx: number): { lenTicks: number; stepTicks: number; steps: number } {
    const row = this.host.g.drums[laneIdx];
    const lenTicks = rowSpan(row, count(this.host.g)) * 6;
    const stepTicks = divisions[row.division] ?? 6;
    return { lenTicks, stepTicks, steps: Math.max(1, Math.round(lenTicks / stepTicks)) };
  }

  private previewStage(lane: number, data: DrumLaneCopy, hubTag?: string): void {
    this.host.stage.innerHTML = circleStageSvg({
      g: this.host.g,
      bar: this.host.bar,
      selectedLane: this.host.getLane(),
      selectedTick: this.host.getTick(),
      colors: this.host.colors,
      padLabel: (i) => this.host.getPadName(i),
      overrideLane: { lane, data },
      hubTag,
    });
    this.host.syncStatus(data);
  }

  private handleDivisionClick(target: HTMLElement): boolean {
    const divBtn = target.closest("[data-cdiv]") as HTMLElement | null;
    if (divBtn) {
      const lane = Number(divBtn.dataset.lane);
      const base = divBtn.dataset.cdiv as "1/8" | "1/16";
      this.host.selectLaneTick(lane, 0);
      this.host.setDivision(lane, setBaseDivision(this.host.g.drums[lane].division, base));
      return true;
    }
    const tripBtn = target.closest("[data-ctrip]") as HTMLElement | null;
    if (tripBtn) {
      const lane = Number(tripBtn.dataset.ctrip);
      this.host.selectLaneTick(lane, 0);
      this.host.setDivision(lane, toggleTripletDivision(this.host.g.drums[lane].division));
      return true;
    }
    const pageBtn = target.closest("[data-cpage]") as HTMLElement | null;
    if (!pageBtn) return false;
    this.host.selectLaneTick(Number(pageBtn.dataset.cpage), 0);
    this.host.refresh();
    return true;
  }

  private startEuc(pill: HTMLElement, e: PointerEvent): boolean {
    const lane = Number(pill.dataset.ceuc);
    const { lenTicks, stepTicks, steps } = this.laneMetrics(lane);
    const orig = this.host.getLaneCopy(lane);
    const info = inferEuclidean(orig.hits, lenTicks, stepTicks);
    if (e.button === 2) {
      e.preventDefault();
      const next =
        info.rotation !== 0
          ? applyEuclideanPattern(orig, info.pulses, lenTicks, stepTicks, 0)
          : { hits: [], steps: {} };
      this.host.selectLaneTick(lane, next.hits[0] ?? 0);
      this.host.commitLane(lane, next, false);
      return true;
    }
    if (e.button !== 0) return false;
    e.preventDefault();
    this.host.selectLaneTick(lane, orig.hits[0] ?? 0);
    this.host.panel.setPointerCapture(e.pointerId);
    this.drag = {
      kind: "euc",
      lane,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      basePulses: info.pulses,
      baseRot: info.rotation,
      steps,
      lenTicks,
      stepTicks,
      lastPulses: info.pulses,
      lastRot: info.rotation,
      data: orig,
      pill,
    };
    return true;
  }

  private makeSculptDrag(
    kind: string,
    lane: number,
    tick: number,
    e: PointerEvent,
    data: DrumLaneCopy
  ): CircleDrag {
    const lock = data.steps?.[tick] ?? {};
    const curVel = typeof lock.vel === "number" ? lock.vel : 1;
    return {
      kind: "sculpt",
      sculpt: kind,
      lane,
      tick,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      dragged: false,
      initRep: Number(lock.repeat ?? 1),
      initRoll: String(lock.roll ?? "even"),
      initFlam: Number(lock.flam ?? 0),
      initShift: Number(lock.shift ?? 0),
      velDrag: kind === "vel" ? createVelKnobDrag(e, curVel) : undefined,
      data,
    };
  }

  private startHaloSculpt(el: HTMLElement, e: PointerEvent): boolean {
    const kind = el.dataset.dsculpt!;
    const lane = Number(el.dataset.lane);
    const tick = Number(el.dataset.tick);
    const d = this.host.getLaneCopy(lane);
    if (e.button === 2) {
      e.preventDefault();
      if (d.steps?.[tick]) {
        if (kind === "vel") delete d.steps[tick].vel;
        else clearDrumField(d.steps[tick], kind);
      }
      this.host.commitLane(lane, d, false);
      return true;
    }
    if (e.button !== 0) return false;
    e.preventDefault();
    if (kind === "every") {
      if (d.hits.includes(tick)) cycleStepEvery(ensureDrumHit(d, tick), e.shiftKey);
      this.host.commitLane(lane, d, false);
      return true;
    }
    this.host.panel.setPointerCapture(e.pointerId);
    this.drag = this.makeSculptDrag(kind, lane, tick, e, d);
    return true;
  }

  private startVertexMod(lane: number, tick: number, e: PointerEvent): boolean {
    e.preventDefault();
    const axis = this.host.getAxis();
    this.host.selectLaneTick(lane, tick);
    const data = this.host.getLaneCopy(lane);
    const initial = modAxisInitial(axis, data.steps?.[tick]);
    this.host.panel.setPointerCapture(e.pointerId);
    this.drag = {
      kind: "mod",
      lane,
      tick,
      id: e.pointerId,
      axis,
      y: e.clientY,
      initial,
      changed: false,
      data,
    };
    this.previewStage(lane, data);
    return true;
  }

  private startVertex(el: HTMLElement, e: PointerEvent): boolean {
    const lane = Number(el.dataset.lane);
    const tick = Number(el.dataset.cvert);
    if (lane !== this.host.getLane() && e.button === 0 && !e.shiftKey) {
      e.preventDefault();
      this.host.selectLaneTick(lane, tick);
      this.host.refresh();
      return true;
    }
    if (e.button === 2) return this.startVertexMod(lane, tick, e);
    if (e.button === 0 && e.shiftKey) {
      e.preventDefault();
      const next = deletePolygonVertex(this.host.getLaneCopy(lane), tick);
      this.host.selectLaneTick(lane, next.hits[0] ?? 0);
      this.host.commitLane(lane, next, false);
      return true;
    }
    if (e.button !== 0) return false;
    e.preventDefault();
    const { lenTicks, stepTicks } = this.laneMetrics(lane);
    this.host.selectLaneTick(lane, tick);
    const data = this.host.getLaneCopy(lane);
    this.drag = {
      kind: "vertex",
      lane,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      tick,
      lenTicks,
      stepTicks,
      dragged: false,
      data,
    };
    return true;
  }

  private startMidpoint(el: HTMLElement, e: PointerEvent): boolean {
    if (e.button !== 0) return false;
    e.preventDefault();
    const lane = Number(el.dataset.lane);
    const midTick = Number(el.dataset.cmid);
    const { lenTicks, stepTicks } = this.laneMetrics(lane);
    const data = insertPolygonVertex(this.host.getLaneCopy(lane), midTick);
    this.host.selectLaneTick(lane, midTick);
    this.host.panel.setPointerCapture(e.pointerId);
    this.drag = {
      kind: "vertex",
      lane,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      tick: midTick,
      lenTicks,
      stepTicks,
      dragged: true,
      data,
    };
    this.previewStage(lane, data, `+ Step ${Math.round(midTick / stepTicks) + 1}`);
    return true;
  }

  private startEdgeRotate(el: HTMLElement, e: PointerEvent): boolean {
    if (e.button !== 2) return false;
    e.preventDefault();
    const lane = Number(el.dataset.cedge);
    const { lenTicks, stepTicks, steps } = this.laneMetrics(lane);
    const pt = clientToSvg(this.host.stage, e.clientX, e.clientY);
    const orig = this.host.getLaneCopy(lane);
    this.host.selectLaneTick(lane, orig.hits[0] ?? 0);
    this.host.panel.setPointerCapture(e.pointerId);
    this.drag = {
      kind: "edge",
      lane,
      id: e.pointerId,
      startFrac: pointToFraction(pt.x, pt.y),
      steps,
      lenTicks,
      stepTicks,
      lastDelta: 0,
      orig,
      data: orig,
    };
    return true;
  }

  private handleStageTarget(target: HTMLElement, e: PointerEvent): boolean {
    const handlers: Array<[string, (el: HTMLElement, ev: PointerEvent) => boolean]> = [
      ["[data-ceuc]", (el, ev) => this.startEuc(el, ev)],
      [".dcHalo [data-dsculpt]", (el, ev) => this.startHaloSculpt(el, ev)],
      ["[data-cvert]", (el, ev) => this.startVertex(el, ev)],
      ["[data-cmid]", (el, ev) => this.startMidpoint(el, ev)],
      ["[data-cedge]", (el, ev) => this.startEdgeRotate(el, ev)],
    ];
    for (const [sel, fn] of handlers) {
      const hit = target.closest(sel) as HTMLElement | null;
      if (hit) return fn(hit, e);
    }
    return false;
  }

  private trySelectPadCard(target: HTMLElement, e: PointerEvent): boolean {
    if (e.button !== 0 || target.closest("button,select,input")) return false;
    const padCard = target.closest(".dcPadRow[data-lane]") as HTMLElement | null;
    if (!padCard) return false;
    const lane = Number(padCard.dataset.lane);
    const data = this.host.getLaneCopy(lane);
    this.host.selectLaneTick(lane, data.hits[0] ?? 0);
    this.host.refresh();
    return true;
  }

  onPointerDown(e: PointerEvent): boolean {
    const target = e.target as HTMLElement | null;
    if (!target) return false;
    if (e.button === 0 && this.handleDivisionClick(target)) {
      e.preventDefault();
      return true;
    }
    if (this.handleStageTarget(target, e) || this.polyVel.onPointerDown(e)) return true;
    if (this.trySelectPadCard(target, e)) return true;
    const tickEl = target.closest("[data-ctick]") as HTMLElement | null;
    if (!tickEl || e.button !== 0) return false;
    e.preventDefault();
    const lane = Number(tickEl.dataset.lane);
    const tick = Number(tickEl.dataset.ctick);
    const next = insertPolygonVertex(this.host.getLaneCopy(lane), tick);
    this.host.selectLaneTick(lane, tick);
    this.host.commitLane(lane, next, true);
    return true;
  }

  onPointerMove(e: PointerEvent): boolean {
    if (this.polyVel.onPointerMove(e)) return true;
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return false;
    moveCircleDrag(this.host, d, e, (lane, data, tag) => this.previewStage(lane, data, tag));
    return true;
  }

  onPointerUp(e: PointerEvent): boolean {
    if (this.polyVel.onPointerUp(e)) return true;
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return false;
    this.drag = null;
    releasePointerCap(this.host.panel, e.pointerId);
    finishCircleDrag(this.host, d);
    return true;
  }

  onDoubleClick(e: MouseEvent): boolean {
    if (this.polyVel.onDoubleClick(e)) return true;
    const vert = (e.target as Element | null)?.closest("[data-cvert]") as HTMLElement | null;
    if (!vert) return false;
    const lane = Number(vert.dataset.lane);
    const tick = Number(vert.dataset.cvert);
    const next = deletePolygonVertex(this.host.getLaneCopy(lane), tick);
    this.host.selectLaneTick(lane, next.hits[0] ?? 0);
    this.host.commitLane(lane, next, false);
    return true;
  }

  private wheelVertexVelocity(vert: HTMLElement, e: WheelEvent): boolean {
    e.preventDefault();
    const lane = Number(vert.dataset.lane);
    const tick = Number(vert.dataset.cvert);
    const data = this.host.getLaneCopy(lane);
    const hit = ensureDrumHit(data, tick);
    const cur = typeof hit.vel === "number" ? Math.round(hit.vel * 127) : 127;
    const step = e.shiftKey ? 1 : 8;
    const next = clamp(cur + (e.deltaY < 0 ? step : -step), 1, 127);
    hit.vel = next / 127;
    this.host.selectLaneTick(lane, tick);
    this.host.commitLane(lane, data, true);
    return true;
  }

  onWheel(e: WheelEvent): boolean {
    if (this.polyVel.onWheel(e)) return true;
    const target = e.target as Element | null;
    const vert = target?.closest("[data-cvert]") as HTMLElement | null;
    if (vert) return this.wheelVertexVelocity(vert, e);
    const pill = target?.closest("[data-ceuc]") as HTMLElement | null;
    if (!pill) return false;
    e.preventDefault();
    const lane = Number(pill.dataset.ceuc);
    const { lenTicks, stepTicks, steps } = this.laneMetrics(lane);
    const orig = this.host.getLaneCopy(lane);
    const info = inferEuclidean(orig.hits, lenTicks, stepTicks);
    const dir = e.deltaY < 0 ? 1 : -1;
    const next = e.shiftKey
      ? rotatePolygonTicks(orig, dir * stepTicks, lenTicks)
      : applyEuclideanPattern(
          orig,
          clamp(info.pulses + dir, 0, steps),
          lenTicks,
          stepTicks,
          info.rotation
        );
    this.host.selectLaneTick(lane, next.hits[0] ?? 0);
    this.host.commitLane(lane, next, next.hits.length > 0);
    return true;
  }

  cancel(pointerId: number): boolean {
    if (this.polyVel.cancel(pointerId)) return true;
    if (this.drag?.id !== pointerId) return false;
    this.drag = null;
    this.host.refresh();
    return true;
  }
}
