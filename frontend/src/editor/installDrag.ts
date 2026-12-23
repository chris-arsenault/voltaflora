import { changesDelayCard } from "./delayCard";
import { studioState } from "./state";
import { wavePoint, waveMove } from "./samplePanel";
import { node, graphForId, modOffsetFor, wireColor, param } from "./selection";
import { changeDepth, finishDepth, editRoute } from "./modulation";
import { dragModule, drawTransfer, dropModule } from "./drag";
import { moveCable, setKnob, cell, finishMove, connect, cancelPatchDrag } from "./patchActions";
import { cables } from "./connections";
import { unity } from "./faders";
import { detailMove, showDetail } from "./studioController";
import { checkpoint, sync } from "./history";
import { clamp, norm } from "../modules/modules";
import { count } from "../sequencing/rhythm";
import { base, rows, rollPlot } from "./scratchpad";
import { nearestJack } from "./cables";
import { $ } from "./dom";
import { draw } from "./draw";
import { routeOverlay } from "../components/modRings";
import { mods } from "./routes";
import { paint } from "./animation";
import { windowOf } from "../samples/waveform";
import { inspectCable } from "./inspector";

function findContextEdge(cord: HTMLElement | null, input: HTMLElement | null): number {
  if (cord) return +cord.dataset.edge!;
  const port = input?.dataset.port;
  if (!port) return -1;
  const g = graphForId(port);
  const idx = g.wires.findIndex(([, t]) => t === port);
  return idx >= 0 ? idx + modOffsetFor(g) : -1;
}

export function installDrag() {
  document.onpointermove = (e) => {
    if (
      !studioState.drag &&
      (e.target as HTMLInputElement).matches?.(".sampler canvas[data-display]")
    ) {
      const el = e.target as HTMLInputElement,
        action = wavePoint(el, node(el.dataset.display!), e);
      el.style.cursor = action === "pan" ? "grab" : action === "overview" ? "pointer" : "ew-resize";
    }
    if (studioState.drag?.type === "wave") return waveMove(studioState.drag, e);
    const d = studioState.drag;
    if (!d) return;
    if (d.type === "depth") return changeDepth(d, e);
    if (d.type === "module") return dragModule(d, e);
    if (d.type === "moveCable") return moveCable(e, d);
    if (d.type === "wire") cables(e);
    if (d.type === "fader") {
      const snap = d.snap ?? unity;
      const v = d.v + (d.y - e.clientY) / (d.height * (e.shiftKey ? 8 : 1));
      setKnob(d.k, !e.shiftKey && Math.abs(v - snap) < 0.012 ? snap : v);
    }
    if (d.type === "knob") setKnob(d.k, d.v + (d.y - e.clientY) / (e.shiftKey ? 800 : 145));
    if (d.type === "transfer") drawTransfer(e);
    if (d.type === "detail") detailMove(e, d.el);
    if (d.type === "roll") {
      const [x, y] = cell(e, d.el, d.m),
        n = d.n;
      if (!d.moved) {
        if ((d.vel || Math.abs(x - d.x) < 0.08) && Math.abs(e.clientY - d.top) < 3) return;
        if (!d.added) checkpoint();
        d.moved = true;
        studioState.pattern = "Custom";
      }
      if (d.vel) n[3] = clamp(d.v + (d.top - e.clientY) / 110, 0.05, 1);
      else if (d.resize) n[2] = clamp(Math.ceil(x) - n[0], 1, count(studioState.g) - n[0]);
      else {
        n[0] = clamp(d.start + Math.round(x - d.x), 0, Math.max(0, count(studioState.g) - n[2]));
        n[1] = clamp(y, base(d.m), base(d.m) + rows(d.m) - 1);
      }
      rollPlot(d.m);
      sync();
    }
  };

  document.onpointerup = (e) => {
    const d = studioState.drag;
    studioState.drag = null;
    if (!d) return;
    if (d.type === "depth") return finishDepth(d, false);
    if (d.type === "module") return dropModule(d, e);
    if (d.type === "moveCable") return finishMove(e, d);
    if (d.type === "wire") {
      if (Math.hypot(d.x - e.clientX, d.y - e.clientY) > 6)
        connect(nearestJack($("#rack"), e) || document.body);
      else cables();
    }
    if (
      d.type === "knob" &&
      (/^(sampler|membrane|cavity).*\.(Mode|Geometry|Shape)$/.test(d.k) || changesDelayCard(d.k))
    )
      draw();
    if (d.type === "knob" || d.type === "fader") {
      const g = graphForId(d.k);
      routeOverlay(
        $("#rack"),
        g.mods,
        document.elementFromPoint(e.clientX, e.clientY),
        wireColor,
        modOffsetFor(g)
      );
    }
    if (d.type === "transfer") {
      sync();
      mods();
    }
    if (d.type === "detail") {
      showDetail();
      paint();
    }
    if (d.type === "roll" && (d.added || d.moved)) {
      sync();
      if ($("#pattern")) $("#pattern").value = "Custom";
    }
  };

  // A native scroll also sends pointercancel. Keep a tapped source armed across scrolls.
  document.onpointercancel = () => {
    if (studioState.drag) cancelPatchDrag();
  };

  window.addEventListener("blur", () => {
    if (["moveCable", "depth", "wire", "module"].includes(studioState.drag?.type))
      cancelPatchDrag();
  });

  document.ondblclick = (e) => {
    if ((e.target as HTMLElement).closest<HTMLElement>(".depthArc")) return;
    if ((e.target as HTMLInputElement).matches(".sampler canvas[data-display]")) {
      const v = windowOf(node((e.target as HTMLInputElement).dataset.display!));
      v.left = 0;
      v.span = 1;
      paint();
      return;
    }
    const k = (e.target as HTMLElement).closest<HTMLElement>("[data-knob]")?.dataset.knob;
    if (k) {
      const d = param(k);
      setKnob(k, norm(d, d[2]));
    }
  };

  document.oncontextmenu = (e) => {
    const arc = (e.target as HTMLElement).closest<HTMLElement>(".depthArc");
    if (arc) {
      e.preventDefault();
      return editRoute(arc);
    }
    const cord = (e.target as HTMLElement).closest<HTMLElement>("[data-edge]"),
      input = (e.target as HTMLElement).closest<HTMLElement>(".jack:not(.out)");
    if (cord || input) {
      const raw = findContextEdge(cord, input);
      if (raw >= 0) {
        e.preventDefault();
        inspectCable(raw, e);
        return;
      }
    }
    if ((e.target as HTMLInputElement).dataset.roll !== undefined) e.preventDefault();
    const k = (e.target as HTMLElement).closest<HTMLElement>("[data-knob]")?.dataset.knob;
    if (k) {
      e.preventDefault();
      mods(k);
    }
  };
}
