import { studioState } from "./state";
import { dlg, $, toast } from "./dom";
import { startDepth } from "./modulation";
import { checkpoint, update, sync } from "./history";
import { drawTransfer } from "./drag";
import { detailDown, openEditor } from "./studioController";
import { cell, connect, beginMove, choose, xy, setKnob } from "./patchActions";
import { count } from "../sequencing/rhythm";
import { rollPlot } from "./scratchpad";
import { node, active, graphForId, modOffsetFor, resolveEdge } from "./selection";
import { isExpression } from "../engine/expression";
import { ribbons } from "./cables";
import { highlightCable, cables } from "./connections";
import { wavePoint, waveMove } from "./samplePanel";
import { windowOf } from "../samples/waveform";
import { mods } from "./routes";
import { clamp } from "../modules/modules";
import { unity } from "./faders";
import { faderDrag, knobDrag, snapFader } from "../components/valueControl";
import { special } from "../views/studio";

export function installPointer() {
  document.onpointerdown = (e) => {
    const el = e.target as HTMLInputElement,
      j = el.closest<HTMLElement>(".jack"),
      k = el.closest<HTMLElement>("[data-knob]")?.dataset.knob;
    if (el.dataset.time) return;
    const arc = el.closest<HTMLElement>(".depthArc");
    if (arc && !e.button && !studioState.chosen && !dlg.open) return startDepth(arc, e);
    if (el.dataset.response !== undefined) {
      if (e.button) return;
      e.preventDefault();
      const menu = dlg.querySelector('[data-field="curve"]');
      if (!menu.querySelector('[value="drawn"]')) menu.add(new Option("Drawn", "drawn"));
      menu.value = "drawn";
      checkpoint();
      el.setPointerCapture(e.pointerId);
      studioState.drag = { type: "transfer", i: +el.dataset.response, el };
      drawTransfer(e);
      return;
    }
    if (el.id === "detail") {
      detailDown(e, el);
      return;
    }
    if (dlg.open && el.type === "range") checkpoint();
    if (!dlg.open && el.dataset.roll !== undefined && [0, 2].includes(e.button)) {
      const m = +el.dataset.roll,
        [x, y] = cell(e, el, m);
      const tool = m && $(".scratchTools")?.offsetWidth ? studioState.scratchTool : "Draw";
      if (tool === "Pan") return;
      e.preventDefault();
      if (x < 0 || x >= count(studioState.g)) return;
      const notes = studioState.g.notes[m];
      let n = notes.find((a) => x >= a[0] && x < a[0] + a[2] && a[1] === y);
      if ((e.shiftKey || tool === "Erase") && !e.button) {
        if (n)
          update(() => {
            notes.splice(notes.indexOf(n!), 1);
            studioState.scratchSelection = null;
            studioState.pattern = "Custom";
          });
        return;
      }
      const added = !n;
      if (added && (e.button || tool === "Velocity")) return;
      if (added) {
        checkpoint();
        studioState.pattern = "Custom";
        n = [Math.floor(x), y, 1, 0.85];
        notes.push(n);
        sync();
      }
      if (!n) return;
      studioState.scratchSelection = n;
      el.setPointerCapture(e.pointerId);
      studioState.drag = {
        type: "roll",
        el,
        m,
        n,
        added,
        x,
        y,
        start: n[0],
        v: n[3],
        top: e.clientY,
        resize: added || x > n[0] + n[2] - 0.22,
        vel: e.button === 2 || tool === "Velocity",
      };
      rollPlot(m);
      return;
    }
    if (e.button || dlg.open || (studioState.group && el.closest<HTMLElement>("article"))) return;
    if (studioState.chosen && (k || (j && !j.classList.contains("out")))) {
      connect(el);
      return;
    }
    const title = el.closest<HTMLElement>("[data-move-module]");
    if (title && !el.closest<HTMLElement>("button,input,select,[data-do]")) {
      e.preventDefault();
      title.setPointerCapture(e.pointerId);
      studioState.drag = {
        type: "module",
        n: node(title.closest<HTMLElement>("[data-id]")!.dataset.id!),
        x: e.clientX,
        y: e.clientY,
        title,
      };
      return;
    }
    const edgeEl = el.closest<HTMLElement>("[data-edge]");
    if (edgeEl && !studioState.chosen) {
      e.preventDefault();
      const raw = +edgeEl.dataset.edge!;
      const { graph, index } = resolveEdge(raw);
      if (edgeEl.dataset.ribbon) {
        studioState.openRibbon = ribbons(graph.wires).get(index).key;
        highlightCable(null);
        cables();
        return;
      }
      const dist = (key: string) => {
        const r = $('[data-port="' + key + '"] i').getBoundingClientRect();
        return Math.hypot(r.x + r.width / 2 - e.clientX, r.y + r.height / 2 - e.clientY);
      };
      const [a, b] = graph.wires[index];
      return beginMove(raw, dist(a) < dist(b) ? 0 : 1, e);
    }
    if (j) {
      e.preventDefault();
      const s = j.dataset.port!;
      const jGraph = isExpression(s) ? active() : graphForId(s);
      const jOff = modOffsetFor(jGraph);
      if (j.classList.contains("out") && e.shiftKey) {
        const matching = jGraph.wires.filter(([src]: any) => src === s);
        if (matching.length === 1) return beginMove(jOff + jGraph.wires.indexOf(matching[0]), 0, e);
        if (matching.length > 1)
          return toast("Drag the individual cable near this output to move its source.");
      }
      if (j.classList.contains("out")) {
        if (s === studioState.chosen) {
          choose("");
          return;
        }
        choose(s);
        studioState.drag = { type: "wire", x: e.clientX, y: e.clientY };
      } else {
        const a = jGraph.wires.find((edge: any) => edge[1] === s);
        if (a) beginMove(jOff + jGraph.wires.indexOf(a), 1, e);
        else toast("Start from a colored output socket.");
      }
      return;
    }
    if (
      studioState.chosen &&
      !el.closest<HTMLElement>(".rackNav") &&
      (e.pointerType !== "touch" || el.closest<HTMLElement>("button"))
    )
      choose("");
    if (el.matches(".sampler canvas[data-display]")) {
      const n = node(el.dataset.display!),
        action = wavePoint(el, n, e),
        v = windowOf(n);
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      studioState.drag = {
        type: "wave",
        action,
        n,
        el,
        start: n.p[action],
        left: v.left,
        x: xy(e, el)[0],
      };
      if (action === "overview") waveMove(studioState.drag, e);
      return;
    }
    if (el.dataset.config) {
      e.preventDefault();
      mods(k);
      return;
    }
    if (k && el.closest<HTMLElement>(".fader")!) {
      e.preventDefault();
      checkpoint();
      const f = el.closest<HTMLElement>(".fader")!,
        r = f.querySelector(".throw")!.getBoundingClientRect(),
        snap = f.classList.contains("mixFader") ? 0.5 : unity;
      f.focus({ preventScroll: true });
      f.setPointerCapture(e.pointerId);
      let v = node(k.split(".")[0]).p[k.split(".")[1]];
      if (el.closest<HTMLElement>(".throw") && !el.closest<HTMLElement>(".cap") && e.detail < 2) {
        v = clamp((r.bottom - e.clientY) / r.height);
        v = snapFader(v, snap);
        setKnob(k, v);
      }
      studioState.drag = {
        type: "fader",
        k,
        value: faderDrag(e, v, { height: r.height, snap }),
      };
      return;
    }
    if (k) {
      e.preventDefault();
      checkpoint();
      studioState.drag = {
        type: "knob",
        k,
        value: knobDrag(e, node(k.split(".")[0]).p[k.split(".")[1]]),
      };
      return;
    }
    if (el.dataset.display && special.includes(node(el.dataset.display!).t)) {
      openEditor(el.dataset.display!);
      return;
    }
    if (el.type === "range") checkpoint();
  };
}
