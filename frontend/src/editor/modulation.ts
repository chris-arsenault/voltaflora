import { $, dlg } from "./dom";
import { active, resolveEdge, node, wireColor } from "./selection";
import { drawRange, routeOverlay, percent } from "../components/modRings";
import { mods } from "./routes";
import { studioState } from "./state";
import { snapshot, sync } from "./history";
import { clamp } from "../modules/modules";
import { knob } from "./moduleCard";

export function refreshDepths(parent = $("#rack")) {
  if (!parent) return;
  for (const arc of parent.querySelectorAll(".depthArc")) {
    const { graph, index } = resolveEdge(+arc.dataset.depth!);
    const m = graph.mods[index];
    if (!m) continue;
    const [id, k] = m.dest.split(".");
    drawRange(arc, node(id).p[k], m.depth, arc.dataset.type, m.polarity);
  }
}

export function editRoute(arc: any) {
  const { graph, index } = resolveEdge(+arc.dataset.depth);
  mods(graph.mods[index].dest, index);
  const row = dlg.querySelector('[data-mod="' + index + '"]');
  row?.classList.add("currentMap");
  row?.scrollIntoView({ block: "nearest" });
  row?.querySelector("[data-field=depth]")?.focus({ preventScroll: true });
}

export function startDepth(arc: any, e: any) {
  const { graph, index, offset } = resolveEdge(+arc.dataset.depth!);
  const m = graph.mods[index];
  const d: Record<string, any> = (studioState.drag = {
    type: "depth",
    arc,
    m,
    y: e.clientY,
    initial: m.depth,
    before: snapshot(),
  });
  e.preventDefault();
  arc.setPointerCapture(e.pointerId);
  routeOverlay($("#rack"), graph.mods, arc, wireColor, offset);
  const read = document.createElement("output");
  read.className = "depthValue";
  read.style.color = wireColor(m.src);
  read.textContent = percent(m.depth);
  arc.closest(".control").append(read);
  d.read = read;
}

export function changeDepth(d: any, e: any) {
  const value = clamp(d.m.depth + (d.y - e.clientY) / (e.shiftKey ? 800 : 125), -1, 1);
  d.y = e.clientY;
  d.m.depth = Math.round(value * 1000) / 1000;
  d.read.textContent = percent(d.m.depth);
  refreshDepths(d.arc.closest(".control"));
  sync();
}

export function finishDepth(d: any, cancel: any) {
  d.read.remove();
  if (cancel) d.m.depth = d.initial;
  if (d.initial !== d.m.depth) {
    studioState.undo.push(d.before);
    if (studioState.undo.length > 65) studioState.undo.shift();
    studioState.redo = [];
  }
  sync();
  const el = d.arc.closest(".control");
  const [id, k] = d.m.dest.split(".");
  if (el?.isConnected) el.outerHTML = knob(node(id), k);
  refreshDepths();
  routeOverlay($("#rack"), active().mods, null, wireColor);
}
