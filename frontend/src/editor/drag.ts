import { studioState } from "./state";
import {
  active,
  graphForId,
  resolveEdge,
  targetGraph,
  viewFor,
  node,
  wireColor,
  cname,
} from "./selection";
import { clamp, ports } from "../modules/modules";
import { domains, response } from "../engine/bindings";
import { all, $ } from "./dom";
import { choose, applyInsertion } from "./patchActions";
import { traceSource } from "./trace";
import { routeOverlay } from "../components/modRings";
import { fixed } from "./mixerPanel";
import { insertion } from "./patchEdit";
import { update } from "./history";
import type { ModuleNode } from "../engine/model";
import { reorder } from "./rackLayout";

function planCableInsertion(rawIndex: number, n: ModuleNode) {
  const modGraph = graphForId(n.id);
  const { graph: cordGraph, index: cordIdx } = resolveEdge(rawIndex);
  if (cordGraph !== modGraph) return undefined;
  const plan = insertion(viewFor(modGraph), cordIdx, n);
  return plan ? Object.assign(plan, { graph: modGraph }) : undefined;
}

export function drawTransfer(e: any) {
  const { el, i } = studioState.drag,
    graph = targetGraph(),
    m = graph.mods[i],
    r = el.getBoundingClientRect();
  let x = clamp((((e.clientX - r.left) * 132) / r.width - 6) / 120),
    y = clamp((34 - ((e.clientY - r.top) * 68) / r.height) / 26, -1, 1);
  const type = ports(viewFor(graph), "outputs")[m.src];
  const [lo, hi] = domains[type].range;
  x = clamp(Math.abs(response(lo + x * (hi - lo), type, { ...m, curve: 1, transfer: null })));
  const index = Math.round(x * 32),
    start = studioState.drag.prev ?? index;
  m.transfer ??= Array.from({ length: 33 }, (_, j) => (j / 32) ** m.curve);
  const old = m.transfer[start];
  for (let j = Math.min(start, index); j <= Math.max(start, index); j++)
    m.transfer[j] =
      start === index ? Math.abs(y) : old + ((Math.abs(y) - old) * (j - start)) / (index - start);
  studioState.drag.prev = index;
}

export function clearDrop() {
  for (const x of all(".dropYes,.dropNo,.reorderTarget,.reorderAfter"))
    x.classList.remove("dropYes", "dropNo", "reorderTarget", "reorderAfter");
}

export function visibleCards(card: any) {
  return [...card.parentElement.querySelectorAll(":scope > article[data-id]")].map((el) =>
    node(el.dataset.id!)
  );
}

export function dragModule(d: any, e: any) {
  if (!d.badge) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    if (studioState.chosen) choose("");
    traceSource(null);
    const rack = $("#rack");
    rack.classList.add("moduleDrag");
    routeOverlay(rack, active().mods, null, wireColor);
    d.badge = document.createElement("span");
    d.badge.className = "dragBadge";
    document.body.append(d.badge);
  }
  d.badge.style.transform = "translate(" + (e.clientX + 12) + "px," + (e.clientY + 14) + "px)";
  // Pointer capture keeps delivery stable. Hit-test the actual drop location.
  const target = document.elementFromPoint(e.clientX, e.clientY);
  const cord = target?.closest<HTMLElement>("[data-edge]"),
    card = target?.closest<HTMLElement>("article[data-id]");
  const i = cord && !fixed.includes(d.n.t) ? +cord.dataset.edge! : null;
  const rect = card?.getBoundingClientRect(),
    after = !!rect && e.clientX > rect.left + rect.width / 2;
  if (i === d.index && card === d.card && after === d.after) return;
  d.after = after;
  clearDrop();
  d.index = i;
  d.card = card;
  d.badge.textContent = cname(d.n.id);
  if (i !== null) {
    const ok = planCableInsertion(i, d.n);
    $('.wire[data-edge="' + i + '"]')?.classList.add(ok ? "dropYes" : "dropNo");
    d.badge.textContent = ok ? "Insert " + cname(d.n.id) : "Incompatible cable";
  } else if (
    card &&
    card.dataset.id !== d.n.id &&
    node(card!.dataset.id!)?.section === d.n.section
  ) {
    card.classList.add(after ? "reorderAfter" : "reorderTarget");
  }
}

export function endModuleDrag(d: any) {
  clearDrop();
  d.badge?.remove();
  $("#rack")?.classList.remove("moduleDrag");
}

export function dropModule(d: any, e: any) {
  dragModule(d, e);
  const { n, index, card } = d,
    id = card?.dataset.id;
  endModuleDrag(d);
  if (!d.badge || node(n.id) !== n) return;
  if (index != null) return applyInsertion(planCableInsertion(index, n));
  if (id && n.id !== id && node(id)?.section === n.section)
    update(() => {
      reorder(graphForId(n.id).nodes, visibleCards(card), n, node(id), d.after);
    });
}
