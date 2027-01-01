import { clamp } from "../engine/values";
import { knobDrag, type ValueDrag } from "../components/valueControl";
import { DrumRampController } from "./drumRamp";
import {
  clearDrumField,
  cycleStepEvery,
  cycleStepFlam,
  cycleStepRoll,
  expressionStemMarkup,
  formatDragTag,
  sculptStepFlam,
  sculptStepNudge,
  sculptStepRatchet,
  stepTileHelpData,
  stepTileMarkup,
  toggleStepAccent,
  toggleStepRatchet,
} from "./drumSculpt";
import { ensureDrumHit as ensureHit, type DrumLaneCopy } from "./drumSculptMath";

export type { DrumLaneCopy };

export interface DrumGestureHost {
  panel: HTMLElement;
  plot: HTMLElement;
  rows: HTMLElement[];
  getAxis(): string;
  getLane(): number;
  getTick(): number;
  selectLaneTick(lane: number, tick: number): void;
  getLaneCopy(lane: number): DrumLaneCopy;
  getPadName(lane: number): string;
  getHumanize(lane: number): number;
  setHumanize(lane: number, pct: number): void;
  commitLane(lane: number, d: DrumLaneCopy, shouldAudition: boolean): void;
  editCurrentStep(fn: (hit: Record<string, unknown>) => void, shouldAudition: boolean): void;
  syncStatus(d: DrumLaneCopy): void;
  refresh(): void;
}

interface TileSculptState {
  kind: string;
  lane: number;
  tick: number;
  stepNum: number;
  x: number;
  y: number;
  id: number;
  dragged: boolean;
  d: DrumLaneCopy;
  initRep: number;
  initRoll: string;
  initFlam: number;
  initShift: number;
  stepBtn: HTMLElement;
  levelBtn: HTMLElement | null;
}

interface HumanState {
  lane: number;
  x: number;
  y: number;
  id: number;
  dragged: boolean;
  value: ValueDrag;
  next: number;
  el: HTMLElement;
}

function releaseCap(panel: HTMLElement, id: number): void {
  try {
    if (panel.hasPointerCapture(id)) panel.releasePointerCapture(id);
  } catch {
    // Ignore synthetic events without pointer capture.
  }
}

class DrumGestureController {
  private sculpt: TileSculptState | null = null;
  private human: HumanState | null = null;
  private readonly ramp: DrumRampController;

  constructor(private readonly host: DrumGestureHost) {
    this.ramp = new DrumRampController({
      ...host,
      updateStepDom: (btn, lvl, lane, tick, stepNum, d) =>
        this.updateStepDom(btn, lvl, lane, tick, stepNum, d),
    });
  }

  busy(): boolean {
    return Boolean(this.sculpt || this.human || this.ramp.busy());
  }

  private showTileTag(rowEl: HTMLElement, stepBtn: HTMLElement, text: string): void {
    const tag = rowEl.querySelector(".dmTileTag") as HTMLElement | null;
    if (!tag) return;
    tag.hidden = false;
    tag.textContent = text;
    const left = parseFloat(stepBtn.style.left) + parseFloat(stepBtn.style.width) / 2;
    tag.style.left = `${clamp(left, 6, 94)}%`;
  }

  private hideAllTileTags(): void {
    for (const tag of this.host.panel.querySelectorAll<HTMLElement>(".dmTileTag"))
      tag.hidden = true;
  }

  private updateStepDom(
    btn: HTMLElement | null,
    lvl: HTMLElement | null,
    lane: number,
    tick: number,
    stepNum: number,
    d: DrumLaneCopy
  ): void {
    const on = d.hits.includes(tick);
    const lock = d.steps?.[tick] || {};
    if (btn) {
      btn.innerHTML = stepTileMarkup(on, lock);
      btn.classList.toggle("flam", Boolean(on && Number(lock.flam ?? 0) > 0));
      btn.style.setProperty("--v", String(lock.vel ?? 1));
      const tip = stepTileHelpData(this.host.getPadName(lane), stepNum, on, lock);
      if (tip) btn.dataset.help = JSON.stringify(tip);
      else delete btn.dataset.help;
    }
    if (lvl) {
      lvl.innerHTML = expressionStemMarkup(this.host.getAxis(), on, lock, tick);
      lvl.style.setProperty("--v", String(lock.vel ?? 1));
    }
  }

  private mutateStep(
    lane: number,
    tick: number,
    fn: (d: DrumLaneCopy) => void,
    audition: boolean
  ): void {
    this.host.selectLaneTick(lane, tick);
    const d = this.host.getLaneCopy(lane);
    fn(d);
    this.host.commitLane(lane, d, audition);
  }

  private stepTarget(el: HTMLElement): { lane: number; tick: number; stepBtn: HTMLElement } | null {
    const stepBtn = el.closest("[data-tick]") as HTMLElement | null;
    if (!stepBtn) return null;
    const laneEl = stepBtn.closest("[data-lane]") as HTMLElement | null;
    return {
      lane: laneEl ? Number(laneEl.dataset.lane) : this.host.getLane(),
      tick: Number(stepBtn.dataset.tick),
      stepBtn,
    };
  }

  private handleRightClickTarget(target: HTMLElement | null, e: PointerEvent): boolean {
    if (e.button !== 2) return false;
    const markBtn = target?.closest("[data-dmark]") as HTMLElement | null;
    if (markBtn) {
      e.preventDefault();
      this.host.editCurrentStep((hit) => clearDrumField(hit, markBtn.dataset.dmark!), false);
      return true;
    }
    const everyBtn = target?.closest("[data-every-tick]") as HTMLElement | null;
    if (!everyBtn) return false;
    e.preventDefault();
    const tick = Number(everyBtn.dataset.everyTick);
    this.mutateStep(
      this.host.getLane(),
      tick,
      (d) => {
        if (d.steps?.[tick]) clearDrumField(d.steps[tick], "every");
      },
      false
    );
    return true;
  }

  private handleRightClickSculpt(el: HTMLElement, kind: string): boolean {
    if (kind === "human") {
      this.host.setHumanize(Number(el.dataset.lane), 0);
      return true;
    }
    const t = this.stepTarget(el);
    if (!t) return false;
    this.mutateStep(
      t.lane,
      t.tick,
      (d) => {
        if (d.steps?.[t.tick]) clearDrumField(d.steps[t.tick], kind);
      },
      false
    );
    return true;
  }

  private handleInstantClick(el: HTMLElement, kind: string, shiftKey: boolean): boolean {
    if (kind === "accent") {
      const tick = Number(el.dataset.tick);
      this.mutateStep(
        this.host.getLane(),
        tick,
        (d) => {
          if (d.hits.includes(tick)) toggleStepAccent(ensureHit(d, tick));
        },
        true
      );
      return true;
    }
    if (kind !== "every") return false;
    const t = this.stepTarget(el);
    if (!t) return false;
    this.mutateStep(
      t.lane,
      t.tick,
      (d) => {
        if (d.hits.includes(t.tick)) cycleStepEvery(ensureHit(d, t.tick), shiftKey);
      },
      false
    );
    return true;
  }

  private beginTileSculpt(el: HTMLElement, kind: string, e: PointerEvent): boolean {
    const t = this.stepTarget(el);
    if (!t) return false;
    this.host.selectLaneTick(t.lane, t.tick);
    const d = this.host.getLaneCopy(t.lane);
    const lock = d.steps?.[t.tick] || {};
    this.sculpt = {
      kind,
      lane: t.lane,
      tick: t.tick,
      stepNum: Number(t.stepBtn.dataset.index || 1),
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      dragged: false,
      d,
      initRep: Number(lock.repeat ?? 1),
      initRoll: String(lock.roll ?? "even"),
      initFlam: Number(lock.flam ?? 0),
      initShift: Number(lock.shift ?? 0),
      stepBtn: t.stepBtn,
      levelBtn: this.host.plot.querySelector(`[data-tick="${t.tick}"]`) as HTMLElement | null,
    };
    return true;
  }

  onPointerDown(e: PointerEvent): boolean {
    const target = e.target as HTMLElement | null;
    if (this.handleRightClickTarget(target, e)) return true;
    const scEl = target?.closest("[data-dsculpt]") as HTMLElement | null;
    if (!scEl) return false;
    const kind = scEl.dataset.dsculpt!;
    if (e.button === 2) {
      e.preventDefault();
      return this.handleRightClickSculpt(scEl, kind);
    }
    if (e.button !== 0) return false;
    e.preventDefault();
    if (this.handleInstantClick(scEl, kind, e.shiftKey)) return true;
    if (kind === "human") {
      const lane = Number(scEl.dataset.lane);
      this.human = {
        lane,
        x: e.clientX,
        y: e.clientY,
        id: e.pointerId,
        dragged: false,
        value: knobDrag(e, this.host.getHumanize(lane), { max: 100 }),
        next: this.host.getHumanize(lane),
        el: scEl,
      };
      return true;
    }
    return this.beginTileSculpt(scEl, kind, e);
  }

  tryStartVelocityRamp(levelBtn: HTMLElement, e: PointerEvent): boolean {
    return this.ramp.tryStart(levelBtn, e);
  }

  private moveHuman(e: PointerEvent): boolean {
    const h = this.human;
    if (!h || h.id !== e.pointerId) return false;
    const dx = e.clientX - h.x;
    const dy = e.clientY - h.y;
    if (!h.dragged && Math.abs(dx) + Math.abs(dy) > 3) {
      h.dragged = true;
      this.host.panel.setPointerCapture(e.pointerId);
    }
    if (!h.dragged) return true;
    const next = (h.next = Math.round(h.value.move(e)));
    h.el.classList.toggle("active", next > 0);
    const b = h.el.querySelector("b");
    if (b) b.textContent = `${next}%`;
    const info = this.host.panel.querySelector(".dmInfo");
    if (info) info.textContent = `Pad Humanize · ${next}%`;
    return true;
  }

  private moveSculpt(e: PointerEvent): boolean {
    const s = this.sculpt;
    if (!s || s.id !== e.pointerId) return false;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!s.dragged && Math.abs(dx) + Math.abs(dy) > 3) {
      s.dragged = true;
      this.host.panel.setPointerCapture(e.pointerId);
    }
    if (!s.dragged) return true;
    const hit = ensureHit(s.d, s.tick);
    if (s.kind === "ratchet") sculptStepRatchet(hit, s.initRep, s.initRoll, dy, dx);
    else if (s.kind === "flam") sculptStepFlam(hit, s.initFlam, dx);
    else if (s.kind === "nudge") sculptStepNudge(hit, s.initShift, dx);
    this.updateStepDom(s.stepBtn, s.levelBtn, s.lane, s.tick, s.stepNum, s.d);
    this.showTileTag(this.host.rows[s.lane], s.stepBtn, formatDragTag(s.kind, hit));
    this.host.syncStatus(s.d);
    return true;
  }

  onPointerMove(e: PointerEvent): boolean {
    return this.moveHuman(e) || this.moveSculpt(e) || this.ramp.onMove(e);
  }

  private finishSculpt(s: TileSculptState, id: number): void {
    this.sculpt = null;
    releaseCap(this.host.panel, id);
    this.hideAllTileTags();
    if (!s.dragged) {
      const hit = ensureHit(s.d, s.tick);
      if (s.kind === "ratchet") toggleStepRatchet(hit);
      else if (s.kind === "flam") cycleStepFlam(hit);
      else return;
    }
    this.host.commitLane(s.lane, s.d, true);
  }

  onPointerUp(e: PointerEvent): boolean {
    if (this.human?.id === e.pointerId) {
      const h = this.human;
      this.human = null;
      releaseCap(this.host.panel, e.pointerId);
      if (h.dragged) {
        this.host.setHumanize(h.lane, h.next);
      }
      return true;
    }
    if (this.sculpt?.id === e.pointerId) {
      this.finishSculpt(this.sculpt, e.pointerId);
      return true;
    }
    return this.ramp.onUp(e);
  }

  onClickMark(markEl: HTMLElement, shiftKey: boolean): boolean {
    const kind = markEl.dataset.dmark;
    if (!kind) return false;
    const ops: Record<string, [(h: Record<string, unknown>) => unknown, boolean]> = {
      accent: [toggleStepAccent, true],
      flam: [cycleStepFlam, true],
      ratchet: [toggleStepRatchet, true],
      roll: [cycleStepRoll, true],
      every: [(h) => cycleStepEvery(h, shiftKey), false],
    };
    const op = ops[kind];
    if (op) this.host.editCurrentStep(op[0], op[1]);
    return Boolean(op);
  }

  cancel(pointerId: number): boolean {
    const rampHit = this.ramp.cancel(pointerId);
    const active = rampHit || this.human?.id === pointerId || this.sculpt?.id === pointerId;
    if (!active) return false;
    this.human = this.sculpt = null;
    this.hideAllTileTags();
    this.host.refresh();
    return true;
  }
}

export function createDrumGestures(host: DrumGestureHost) {
  return new DrumGestureController(host);
}
