import { changesDelayCard } from "./delayCard";
import { node, active, graphForId, resolveEdge, nice, param, wireColor } from "./selection";
import { loadFiles } from "./samplePanel";
import { update, checkpoint, sync } from "./history";
import { visibleCards } from "./drag";
import { reorder } from "./rackLayout";
import { $, dlg, toast, all } from "./dom";
import { studioState } from "./state";
import { cables } from "./connections";
import { cancelPatchDrag, setKnob, choose } from "./patchActions";
import { editRoute, refreshDepths } from "./modulation";
import { keySteps, knobKey } from "../components/valueControl";
import { DEPTH_RANGE, percent, routeOverlay } from "../components/modRings";
import { inspectCable } from "./inspector";
import { play } from "./playback";
import { openPinVersionModal } from "../seedbank/marketStore";
import { openEditor } from "./studioController";
import { deskKeys } from "../views/desk";
import { mods } from "./routes";
import { faderPosition } from "../engine/values";
import { paint } from "./animation";
import { rollPlot } from "./scratchpad";
import { draw } from "./draw";

/** Level controls step in decibels rather than in knob travel. */
function stepDecibels(x: number, steps: number, send: boolean): number {
  if (!Number.isFinite(steps)) return steps > 0 ? 1 : 0;
  const position = (db: number) => (send ? 10 ** (db / 60) : faderPosition(10 ** (db / 20)));
  if (!x) return steps > 0 ? position(-80) : 0;
  const next = (send ? 60 * Math.log10(x) : 6 + 80 * Math.log10(x)) + steps;
  return next < -80 ? 0 : position(next);
}

export function installKeys() {
  document.ondragover = (e) => {
    if ((e.target as HTMLElement).closest<HTMLElement>(".sampler")) e.preventDefault();
  };

  document.ondrop = (e) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id;
    if (id && node(id)?.t === "sampler" && e.dataTransfer!.files.length) {
      e.preventDefault();
      loadFiles(node(id), e.dataTransfer!.files);
    }
  };

  document.addEventListener("dblclick", (e) => {
    const handle = (e.target as HTMLElement).closest<HTMLElement>(".terminal [data-move-module]");
    if (handle) update(() => delete node(handle.closest("article")!.dataset.id!).rackSlot);
  });

  document.onkeydown = (e) => {
    if (
      (e.target as HTMLInputElement).matches(".terminal [data-move-module]") &&
      ["ArrowLeft", "ArrowRight"].includes(e.key)
    ) {
      e.preventDefault();
      const card = (e.target as HTMLElement).closest<HTMLElement>("article"),
        n = node(card!.dataset.id!),
        list = visibleCards(card);
      const right = e.key === "ArrowRight",
        next = list[list.indexOf(n) + (right ? 1 : -1)];
      if (next) update(() => reorder(graphForId(n.id).nodes, list, n, next, right));
      $('[data-id="' + n.id + '"] [data-move-module]')?.focus({ preventScroll: true });
      return;
    }
    if (
      e.key === "Escape" &&
      studioState.openRibbon &&
      !studioState.drag &&
      !studioState.chosen &&
      !studioState.cableMenu &&
      !dlg.open
    ) {
      studioState.openRibbon = null;
      cables();
      return;
    }
    if (
      e.key === "Escape" &&
      studioState.openComp &&
      !studioState.drag &&
      !studioState.chosen &&
      !studioState.cableMenu &&
      !dlg.open &&
      !["INPUT", "SELECT", "TEXTAREA"].includes((e.target as HTMLElement).tagName)
    ) {
      studioState.openComp = null;
      draw();
      return;
    }
    if (
      studioState.drag &&
      ["moveCable", "depth", "wire", "module"].includes(studioState.drag.type)
    ) {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelPatchDrag();
      }
      return;
    }
    if ((e.target as HTMLInputElement).matches(".depthArc")) {
      const arc = e.target as HTMLInputElement,
        resolved = resolveEdge(+arc.dataset.depth!),
        m = resolved.graph.mods[resolved.index];
      if (["Enter", "ContextMenu"].includes(e.key)) {
        e.preventDefault();
        return editRoute(arc);
      }
      const depth = knobKey(e, m.depth, DEPTH_RANGE);
      if (depth !== null) {
        e.preventDefault();
        checkpoint();
        m.depth = Math.round(depth * 1000) / 1000;
        const info = JSON.parse(arc.dataset.help!);
        info.tag = percent(m.depth);
        arc.dataset.help = JSON.stringify(info);
        refreshDepths();
        sync();
        toast(nice(m.src) + " · " + percent(m.depth));
        return;
      }
    }
    if (
      (e.target as HTMLInputElement).matches(".wire") &&
      ["Enter", " ", "ContextMenu"].includes(e.key)
    ) {
      e.preventDefault();
      if (!e.repeat) inspectCable(+(e.target as HTMLInputElement).dataset.edge!, e);
      return;
    }
    if (
      (e.target as HTMLInputElement).matches(".inlineName input,.padParam input[type=number]") &&
      ["Escape", "Enter"].includes(e.key)
    ) {
      if (e.key === "Escape") {
        (e.target as HTMLInputElement).value = (e.target as HTMLInputElement).defaultValue;
        (e.target as HTMLInputElement).dispatchEvent(new Event("input", { bubbles: true }));
      }
      e.preventDefault();
      (e.target as HTMLInputElement).blur();
      return;
    }
    if (
      dlg.open &&
      e.code === "Space" &&
      !["SELECT", "INPUT", "TEXTAREA"].includes((e.target as HTMLInputElement).tagName)
    ) {
      e.preventDefault();
      if (!e.repeat) {
        studioState.run = !studioState.run;
        play();
      }
      return;
    }
    if (
      dlg.open ||
      ["INPUT", "SELECT", "TEXTAREA"].includes((e.target as HTMLInputElement).tagName)
    )
      return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      openPinVersionModal();
      return;
    }
    if (
      (e.target as HTMLInputElement).matches("canvas[role=button][data-display]") &&
      ["Enter", " "].includes(e.key)
    ) {
      e.preventDefault();
      openEditor((e.target as HTMLInputElement).dataset.display!);
      return;
    }
    if (studioState.tab === "Composer" && deskKeys(e)) {
      e.preventDefault();
      return;
    }
    const key = (e.target as HTMLInputElement).dataset.knob;
    if (key && e.key === "Enter") {
      mods(key);
      return;
    }
    const steps = key ? keySteps(e) : null;
    if (key && steps !== null) {
      e.preventDefault();
      checkpoint();
      const d = param(key),
        v = node(key.split(".")[0]).p[key.split(".")[1]];
      setKnob(
        key,
        ["fader", "sendGain"].includes(d[3]) ||
          (e.target as HTMLElement).classList.contains("fader")
          ? stepDecibels(v, steps, d[3] === "sendGain")
          : knobKey(e, v, { quantum: d[4] ? 1 / (d[1] - d[0]) : 0 })!
      );
      if (changesDelayCard(key)) draw();
      $('[data-knob="' + key + '"]').focus();
    }
    if (e.key === "Escape") choose("");
    if (e.code === "Space") {
      e.preventDefault();
      if (!e.repeat) $("[data-do=play]").click();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      $(e.shiftKey ? "[data-do=redo]" : "[data-do=undo]").click();
    }
  };

  window.onresize = () => {
    routeOverlay($("#rack"), active().mods, null, wireColor);
    cables();
    paint();
    all("[data-roll]").forEach((el) => rollPlot(+el.dataset.roll));
  };
}
