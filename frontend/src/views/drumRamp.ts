import { clamp } from "../engine/values";
import { drumPhraseRampSvg } from "./drumSculpt";
import { ensureDrumHit, rampVelocityAt, type DrumLaneCopy } from "./drumSculptMath";

export interface DrumRampHost {
  panel: HTMLElement;
  plot: HTMLElement;
  rows: HTMLElement[];
  getAxis(): string;
  getLane(): number;
  selectLaneTick(lane: number, tick: number): void;
  getLaneCopy(lane: number): DrumLaneCopy;
  commitLane(lane: number, d: DrumLaneCopy, shouldAudition: boolean): void;
  syncStatus(d: DrumLaneCopy): void;
  updateStepDom(
    btn: HTMLElement | null,
    lvl: HTMLElement | null,
    lane: number,
    tick: number,
    stepNum: number,
    d: DrumLaneCopy
  ): void;
}

interface RampState {
  lane: number;
  tick: number;
  id: number;
  x0: number;
  y0: number;
  rect: DOMRect;
  dragged: boolean;
  orig: DrumLaneCopy;
  d: DrumLaneCopy;
}

function releaseCap(panel: HTMLElement, id: number): void {
  try {
    if (panel.hasPointerCapture(id)) panel.releasePointerCapture(id);
  } catch {
    // Ignore synthetic events without pointer capture.
  }
}

export class DrumRampController {
  private ramp: RampState | null = null;
  constructor(private readonly host: DrumRampHost) {}

  busy(): boolean {
    return Boolean(this.ramp);
  }

  tryStart(levelBtn: HTMLElement, e: PointerEvent): boolean {
    if (this.host.getAxis() !== "Velocity" || e.button !== 0 || e.shiftKey) return false;
    if (levelBtn.getAttribute("aria-pressed") === "true") return false;
    const lane = this.host.getLane();
    const orig = this.host.getLaneCopy(lane);
    if (!orig.hits.length) return false;
    const rect = this.host.plot.getBoundingClientRect();
    this.ramp = {
      lane,
      tick: Number(levelBtn.dataset.tick),
      id: e.pointerId,
      x0: clamp(e.clientX - rect.left, 0, rect.width),
      y0: clamp(e.clientY - rect.top, 0, rect.height),
      rect,
      dragged: false,
      orig,
      d: structuredClone(orig),
    };
    return true;
  }

  private apply(r: RampState, x1: number, y1: number): void {
    const rowBtns = this.host.rows[r.lane]
      ? Array.from(this.host.rows[r.lane].querySelectorAll<HTMLElement>(".dmStep"))
      : [];
    const lvlBtns = Array.from(this.host.plot.querySelectorAll<HTMLElement>(".dmLevel"));
    r.d = structuredClone(r.orig);
    for (let j = 0; j < lvlBtns.length; j++) {
      const lb = lvlBtns[j];
      const tick = Number(lb.dataset.tick);
      if (!r.d.hits.includes(tick)) continue;
      const cx =
        ((parseFloat(lb.style.left) + parseFloat(lb.style.width) / 2) / 100) * r.rect.width;
      const vel = rampVelocityAt(r.x0, r.y0, x1, y1, cx, r.rect.height);
      if (vel === null) continue;
      ensureDrumHit(r.d, tick).vel = vel;
      this.host.updateStepDom(rowBtns[j] ?? null, lb, r.lane, tick, j + 1, r.d);
    }
    const layer = this.host.plot.querySelector(".dmRampLayer") as HTMLElement | null;
    if (layer) {
      layer.hidden = false;
      layer.innerHTML = drumPhraseRampSvg(r.x0, r.y0, x1, y1, r.rect.width, r.rect.height);
    }
    this.host.syncStatus(r.d);
  }

  onMove(e: PointerEvent): boolean {
    const r = this.ramp;
    if (!r || r.id !== e.pointerId) return false;
    const x1 = clamp(e.clientX - r.rect.left, 0, r.rect.width);
    const y1 = clamp(e.clientY - r.rect.top, 0, r.rect.height);
    if (!r.dragged && Math.hypot(x1 - r.x0, y1 - r.y0) > 5) {
      r.dragged = true;
      this.host.panel.setPointerCapture(e.pointerId);
    }
    if (r.dragged) this.apply(r, x1, y1);
    return true;
  }

  onUp(e: PointerEvent): boolean {
    const r = this.ramp;
    if (!r || r.id !== e.pointerId) return false;
    this.ramp = null;
    releaseCap(this.host.panel, e.pointerId);
    const layer = this.host.plot.querySelector(".dmRampLayer") as HTMLElement | null;
    if (layer) layer.hidden = true;
    if (r.dragged) {
      this.host.commitLane(r.lane, r.d, false);
      return true;
    }
    const vel =
      Math.max(1, Math.round(clamp(1 - r.y0 / Math.max(1, r.rect.height), 0.05, 1) * 127)) / 127;
    ensureDrumHit(r.d, r.tick).vel = vel;
    this.host.selectLaneTick(r.lane, r.tick);
    this.host.commitLane(r.lane, r.d, true);
    return true;
  }

  cancel(pointerId: number): boolean {
    if (this.ramp?.id !== pointerId) return false;
    this.ramp = null;
    const layer = this.host.plot.querySelector(".dmRampLayer") as HTMLElement | null;
    if (layer) layer.hidden = true;
    return true;
  }
}
