import {
  active,
  consoleRack,
  CONSOLE_OFFSET,
  focusForGraph,
  graphForId,
  resolveEdge,
  viewFor,
  wireColor,
  nice,
} from "./selection";
import { studioState } from "./state";
import { displayMeter } from "../components/cableDisplay";
import { pad, $, esc, all } from "./dom";
import { signalType } from "../views/views";
import { cardinality } from "./moduleCard";
import { ports } from "../modules/modules";
import { nearestJack, fanOut, ribbons, cablePath } from "./cables";
import { help } from "../components/hints";
import { polyPort } from "../engine/voices";
import { isConsoleNode } from "../library/instrumentRack";
import { isExpression } from "../engine/expression";
import type { ModuleNode, Patch } from "../engine/model";
import { traceSource } from "./trace";

export function watchCable(container: any, rawIndex: number) {
  const { graph, index } = resolveEdge(rawIndex);
  const [key] = graph.wires[index];
  const tap = {
    key,
    id: ++studioState.watchId,
    focus: focusForGraph(graph),
  };
  const display = displayMeter(container, wireColor(key));
  studioState.cableWatch = { tap, display };
  studioState.work?.port.postMessage({ tap });
  refreshCable(null);
  return () => {
    if (studioState.cableWatch?.tap !== tap) return;
    studioState.cableWatch = null;
    studioState.work?.port.postMessage({ tap: null });
  };
}

export function refreshCable(data: any) {
  if (!studioState.cableWatch) return;
  const { tap, display } = studioState.cableWatch;
  if (data && data.id !== tap.id) return;
  const drumFocus = tap.focus === "sum" || typeof tap.focus === "number";
  if (studioState.mode && drumFocus) return display(null, "Drums bypassed in scratchpad");
  if (!studioState.run) return display(null, "Playback paused");
  display(data, "Listening…");
}

export function cableInfo(s: any, t: any, type: string) {
  const fields = [
    ["From", nice(s)],
    ["To", nice(t)],
  ];
  if (studioState.focusPad !== null)
    fields.unshift([
      "Rack",
      studioState.focusPad === "sum"
        ? "Kit bus"
        : "Pad " + pad(Number(studioState.focusPad) + 1) + " · " + active().name,
    ]);
  return { title: signalType[type], tag: cardinality(s), fields };
}

function isConsoleDest(con: Patch, dest: string): boolean {
  if (dest === "strips.Main") return false;
  const id = dest.split(".")[0];
  const found = con.nodes.find((n: ModuleNode) => n.id === id);
  return Boolean(found && isConsoleNode(found));
}

function isRibbonGrouped(
  bundle: { key: string; indices: number[] } | undefined,
  graph: Patch,
  sockets: Map<string | undefined, Element>
): boolean {
  if (!bundle || bundle.key === studioState.openRibbon) return false;
  return bundle.indices.every((j) => graph.wires[j].every((k) => sockets.has(k)));
}

function edgeHelpAttr(
  grouped: boolean,
  bundle: { key: string; indices: number[] } | undefined,
  graph: Patch,
  s: string,
  t: string,
  outType: string
): string {
  if (grouped && bundle) {
    return help({
      title: "Note ribbon",
      tag: bundle.indices.length + " signals",
      body: nice(s).split(" · ")[0] + " → " + nice(t).split(" · ")[0],
      fields: bundle.indices.map((j) => [graph.wires[j][0].split(".")[1], "–"]),
      gestures: [
        ["Click", "Separate cables until Esc or the next edit"],
        ["Right-click", "Choose a signal to edit"],
      ],
    });
  }
  return help({
    ...cableInfo(s, t, outType),
    gestures: [
      ["Drag", "Move the nearer end"],
      ["Right-click", "Insert or map a module"],
    ],
  });
}

function renderGraphCables(
  graph: Patch,
  offset: number,
  onlyConsole: boolean,
  sockets: Map<string | undefined, Element>,
  box: DOMRect,
  hits: string[],
  paths: string[]
): void {
  const outs = ports(viewFor(graph), "outputs");
  const fan = fanOut(graph.wires, sockets);
  const bundles = ribbons(graph.wires);
  for (const [i, [s, t]] of graph.wires.entries()) {
    if (onlyConsole && !isConsoleDest(graph, t)) continue;
    const start = sockets.get(s),
      end = sockets.get(t);
    if (!start || !end || isPassthroughKitWire(s, t, end)) continue;
    const rawIdx = i + offset;
    const bundle = bundles.get(i);
    const grouped = isRibbonGrouped(bundle, graph, sockets);
    const order = fan.get(end);
    const d = cablePath(start, end, box, rawIdx, null, grouped ? { stripe: order?.i ?? 0 } : order);
    const ribbon = grouped
      ? `data-ribbon="${bundle.indices.map((j: number) => j + offset).join(",")}"`
      : "";
    const info = edgeHelpAttr(grouped, bundle, graph, s, t, outs[s]);
    const label = esc("Cable from " + nice(s) + " to " + nice(t));
    hits.push(`<path class="cableHit" ${ribbon} data-edge="${rawIdx}" d="${d}"/>`);
    paths.push(`<g ${ribbon} class="wire ${grouped ? "ribbon" : ""} ${polyPort(studioState.poly, s) ? "multi" : "single"}" data-edge="${rawIdx}" tabindex="0" role="button" aria-label="${label}" aria-haspopup="dialog" style="--c:${wireColor(s)}" ${info}>
    <path class="jacket" d="${d}"/><path class="cord" d="${d}"/><path class="flow" d="${d}"/>
   </g>`);
  }
}

function isPassthroughKitWire(s: string, t: string, end: Element): boolean {
  return s === "kit.Pair" && t === "strips.Main" && Boolean(end.closest(".passThrough"));
}

function renderLooseCable(
  point: any,
  rack: HTMLElement,
  sockets: Map<string | undefined, Element>,
  snap: HTMLElement | null,
  box: DOMRect,
  paths: string[]
): void {
  if (!point || !sockets.has(studioState.chosen)) return;
  const chosenGraph = isExpression(studioState.chosen) ? active() : graphForId(studioState.chosen);
  rack.style.setProperty("--trace", wireColor(studioState.chosen));
  const d = cablePath(sockets.get(studioState.chosen), snap, box, chosenGraph.wires.length, point);
  paths.push(`<path class="loose" stroke="${wireColor(studioState.chosen)}" d="${d}"/>`);
}

export function cables(point?: any) {
  const svg = $("#wires"),
    rack = $("#rack");
  if (!svg) return;
  studioState.cableMenu?.hidePopover();
  const box = rack.getBoundingClientRect();
  svg.setAttribute("width", box.width);
  svg.setAttribute("height", box.height);
  const sockets = new Map<string | undefined, Element>(
    [...rack.querySelectorAll("[data-port]")].map((el: HTMLElement) => [el.dataset.port, el])
  );
  const snap = point ? nearestJack(rack, point)?.closest<HTMLElement>(".jack.compatible") : null;
  rack.querySelector(".snapped")?.classList.remove("snapped");
  snap?.classList.add("snapped");
  rack.classList.toggle("patching", !!studioState.chosen);
  const paths: string[] = [],
    hits: string[] = [];
  if (studioState.wire) {
    renderGraphCables(active(), 0, false, sockets, box, hits, paths);
    if (consoleRack() !== active()) {
      renderGraphCables(consoleRack(), CONSOLE_OFFSET, true, sockets, box, hits, paths);
    }
  }
  renderLooseCable(point, rack, sockets, snap ?? null, box, paths);
  svg.innerHTML = hits.join("") + paths.join("");
}

function highlightRibbonMembers(rack: HTMLElement, ribbonAttr: string): void {
  for (const raw of ribbonAttr.split(",")) {
    rack.querySelector('.wire[data-edge="' + raw + '"]')?.classList.add("related");
    const member = resolveEdge(+raw);
    for (const key of member.graph.wires[member.index] || []) {
      rack.querySelector('[data-port="' + key + '"]')?.classList.add("traced");
    }
  }
}

export function highlightCable(rawIndex: number | null) {
  traceSource(null);
  for (const el of all(".wire.related")) el.classList.remove("related");
  if (rawIndex == null) return;
  const { graph, index } = resolveEdge(rawIndex);
  if (!graph.wires[index]) return;
  const [s, t] = graph.wires[index],
    rack = $("#rack");
  rack.classList.add("tracing");
  rack.style.setProperty("--trace", wireColor(s));
  for (const key of [s, t])
    rack.querySelector('[data-port="' + key + '"]')?.classList.add("traced");
  const selected = rack.querySelector('.wire[data-edge="' + rawIndex + '"]');
  selected?.classList.add("traced");
  if (selected?.dataset.ribbon) highlightRibbonMembers(rack, selected.dataset.ribbon);
}
