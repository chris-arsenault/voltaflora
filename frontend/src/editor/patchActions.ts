import { modal, dlg, esc, btn, toast, $, all } from "./dom";
import { stereoFx } from "../modules/stereoFx";
import { browser } from "../components/soundBrowser";
import {
  active,
  consoleRack,
  focusForGraph,
  graphForId,
  resolveEdge,
  viewFor,
  param,
  val,
  nice,
  folded,
  cname,
  wireColor,
  node,
} from "./selection";
import { studioState } from "./state";
import { refreshPatchMarks } from "./patchLabels";
import { picker } from "../components/catalog";
import { types, clamp, ports, validate } from "../modules/modules";
import { update, sync, scratchStore } from "./history";
import { lockDefaults } from "../documents/validation";
import { traceSource } from "./trace";
import { moveEnd } from "./patchEdit";
import { nearestJack, cablePath } from "./cables";
import { inspectCable } from "./inspector";
import { endModuleDrag } from "./drag";
import { finishDepth, refreshDepths } from "./modulation";
import { trim } from "../samples/waveform";
import { isExpression } from "../engine/expression";
import type { Lane, Patch } from "../engine/model";
import { writing } from "../views/automationUi";
import { count } from "../sequencing/rhythm";
import { recordPoint } from "../sequencing/automation";
import { q } from "../sequencing/music";
import { clipPos } from "./deskController";
import { publisher } from "./playback";
import { faderLabel } from "../engine/values";
import { knob } from "./moduleCard";
import { paint } from "./animation";
import { routeOverlay } from "../components/modRings";
import { resolve } from "../engine/voices";
import { cables } from "./connections";
import { base, rows } from "./scratchpad";

export function newSend() {
  modal("Add effect send", '<div class="sendBrowser"></div>');
  const items: any[] = Object.entries<any>(stereoFx).map(([k, d]) => ({
    name: d.name,
    desc: d.description,
    color: d.color,
    action: "makeSend:" + k,
    group: ["reverb", "syncdelay"].includes(k) ? "Space & echo" : "Modulation",
  }));
  items.push({
    name: "Empty rack",
    desc: "Build a custom stereo chain.",
    group: "Utility",
    action: "makeSend:empty",
  });
  browser(dlg.querySelector(".sendBrowser"), { items, title: "send effects", scope: "sends" });
}

export function insertOnCable(rawIndex: number, options: any) {
  const { graph, index } = resolveEdge(rawIndex);
  const [s, t] = graph.wires[index];
  studioState.insertionChoices = options;
  modal(
    "Insert module",
    '<div class="insertPath">' +
      esc(nice(s)) +
      " <span>into</span> " +
      esc(nice(t)) +
      '</div><div class="moduleBrowser"></div>'
  );
  picker(dlg, types, [], btn, esc, "Tone & dynamics", studioState.insertionChoices);
}

export function applyInsertion(plan: any) {
  if (!plan) return toast("No free, compatible path through this module. Cable unchanged.");
  const { nodes, wires, n, fresh } = plan;
  const targetGraph: Patch = plan.graph ?? (n.section ? consoleRack() : active());
  if (
    update(() => {
      targetGraph.nodes = nodes;
      targetGraph.wires = wires;
      if (fresh) lockDefaults(targetGraph, n);
      if (n.section) {
        folded.delete("sends");
        folded.delete(n.section);
      } else folded.delete("main");
    })
  ) {
    const card = $('[data-id="' + n.id + '"]');
    card?.scrollIntoView({ block: "nearest" });
    toast(cname(n.id) + " inserted · " + plan.input + " / " + plan.output);
  }
}

export function beginMove(rawIndex: number, side: number, e: any) {
  const { graph, index } = resolveEdge(rawIndex);
  const edge = graph.wires[index];
  studioState.drag = {
    type: "moveCable",
    edge,
    graph,
    rawIndex,
    index,
    side,
    x: e.clientX,
    y: e.clientY,
    moved: false,
    anchor:
      (e.target as HTMLElement).closest<HTMLElement>(".jack") ||
      (e.target as HTMLElement).closest<HTMLElement>("[data-edge]"),
  };
}

export function moveCable(e: any, d: any) {
  const rack = $("#rack");
  if (!rack) return cancelPatchDrag();
  if (!d.moved) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    d.moved = true;
    traceSource(null);
    rack.classList.add("movingEnd");
    rack.style.setProperty("--trace", wireColor(d.edge[0]));
    rack.querySelector('.wire[data-edge="' + d.rawIndex + '"]')?.classList.add("lifting");
    const targetView = viewFor(d.graph);
    for (const jack of rack.querySelectorAll(".jack")) {
      let valid = false;
      if (jack.classList.contains("out") === (d.side === 0)) {
        try {
          valid = !!moveEnd(targetView, d.index, d.side, jack.dataset.port);
        } catch {}
      }
      jack.classList.add(valid ? "compatible" : "bad");
    }
    d.line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    d.line.setAttribute("class", "loose");
    d.line.setAttribute("stroke", wireColor(d.edge[0]));
    $("#wires").append(d.line);
  }
  rack.querySelector(".snapped")?.classList.remove("snapped");
  const end = nearestJack(rack, e)?.closest<HTMLElement>(".jack.compatible");
  end?.classList.add("snapped");
  const fixed = $('[data-port="' + d.edge[1 - d.side] + '"]');
  if (!fixed) {
    if (d.anchor?.matches(".jack"))
      d.line.setAttribute("d", cablePath(d.anchor, null, rack.getBoundingClientRect(), d.index, e));
    return;
  }
  const box = rack.getBoundingClientRect();
  const path =
    end && d.side === 0
      ? cablePath(end, fixed, box, d.index)
      : cablePath(fixed, end, box, d.index, e);
  d.line.setAttribute("d", path);
}

export function finishMove(e: any, d: any) {
  if (!d.moved) {
    setTimeout(() => {
      if (studioState.tab === "Rack" && !studioState.cableMenu && d.graph.wires[d.index] === d.edge)
        inspectCable(d.rawIndex, e);
    }, 0);
    return;
  }
  if (!$("#rack")) return;
  const jack = nearestJack($("#rack"), e)?.closest<HTMLElement>(".jack.compatible");
  const key = jack?.dataset.port;
  choose("");
  if (!key || d.graph.wires[d.index] !== d.edge) return;
  const wires = moveEnd(viewFor(d.graph), d.index, d.side, key);
  if (wires) update(() => (d.graph.wires = wires));
}

export function cancelPatchDrag() {
  const d = studioState.drag;
  studioState.drag = null;
  if (d?.type === "transfer") sync();
  if (d?.type === "module") endModuleDrag(d);
  if (d?.type === "depth") finishDepth(d, true);
  choose("");
}

export function setKnob(key: string, v: any) {
  scratchStore.schedule();
  const [id, k] = key.split("."),
    graph = graphForId(key),
    n = node(id);
  n.p[k] = n.t === "sampler" && ["Start", "End"].includes(k) ? trim(n, k, v) : clamp(v);
  const l = graph.lanes[studioState.mode].find((l: Lane) => l.dest === key && l.on);
  if (writing(l) && studioState.run && (!studioState.mode || studioState.focusPad === null)) {
    const total = count(studioState.g) * (studioState.mode ? 1 : studioState.g.bars);
    recordPoint(l, total, q(clipPos() * total), n.p[k]);
    sync();
  } else if (l) {
    toast("Base changed · automation still reading");
    sync();
  } else {
    publisher.knob(studioState.work, id, k, n.p[k], focusForGraph(graph));
    refreshPatchMarks(graph);
  }
  const control = $('[data-knob="' + key + '"]');
  if (control?.classList.contains("fader")) {
    const x = n.p[k],
      label = control.classList.contains("mixFader") ? val(param(key), x) : faderLabel(x);
    control.querySelector(".cap").style.bottom = x * 100 + "%";
    control.querySelector("b").textContent = label;
    control.setAttribute("aria-valuenow", (100 * x).toFixed(3));
    control.setAttribute("aria-valuetext", label);
  } else if (control) {
    control.outerHTML = knob(n, k);
    refreshDepths();
  }
  $("[data-do=undo]").disabled = false;
  paint();
}

function chosenSourceGraph(port: string): Patch {
  return !port || isExpression(port) ? active() : graphForId(port);
}

export function choose(k: any) {
  routeOverlay($("#rack"), active().mods, null, wireColor);
  $("#rack")?.classList.remove("movingEnd");
  traceSource(null);
  studioState.chosen = k;
  if (k && globalThis.matchMedia?.("(pointer:coarse)").matches)
    toast("Tap an input or dial to connect. Tap the output again to cancel.");
  const srcGraph = chosenSourceGraph(k);
  const srcView = viewFor(srcGraph);
  const type = ports(srcView, "outputs")[k];
  for (const j of all(".jack")) {
    j.classList.remove("bad", "compatible", "snapped");
    if (k && !j.classList.contains("out")) {
      const dest = j.dataset.port;
      const destGraph = graphForId(dest);
      const targetGraph = isExpression(k) ? destGraph : srcGraph;
      const targetView = viewFor(targetGraph);
      let ok = Boolean(ports(targetView, "inputs")[dest]?.includes(type));
      if (ok)
        try {
          resolve({
            ...targetView,
            wires: targetGraph.wires.filter((e: any) => e[1] !== dest).concat([[k, dest]]),
          });
        } catch {
          ok = false;
        }
      j.classList.add(ok ? "compatible" : "bad");
    }
  }
  cables();
}

function connectToKnob(s: string, k: string): void {
  const destGraph = graphForId(k);
  const srcGraph = isExpression(s) ? destGraph : graphForId(s);
  if (srcGraph !== destGraph) {
    toast("Use Note input held signals to modulate across instruments.");
    return;
  }
  if (update(() => destGraph.mods.push({ src: s, dest: k, depth: 0.2, curve: 1 }))) {
    toast("Mapped to " + nice(k));
  }
}

export function connect(el: any) {
  const j = el.closest("[data-port]"),
    k = el.closest("[data-knob]")?.dataset.knob,
    s = studioState.chosen;
  if (!s) return;
  choose("");
  if (k) {
    connectToKnob(s, k);
    return;
  }
  if (!j || j.classList.contains("out")) return;
  const dest = j.dataset.port,
    destGraph = graphForId(dest),
    srcGraph = isExpression(s) ? destGraph : graphForId(s);
  if (srcGraph !== destGraph) {
    toast("Connect signals within the same rack.");
    return;
  }
  const edges = destGraph.wires.filter((e: any) => e[1] !== dest).concat([[s, dest]]);
  try {
    validate({ ...viewFor(destGraph), wires: edges });
    studioState.wire = true;
    update(() => {
      destGraph.wires = edges;
    });
  } catch (e: any) {
    toast(e.message);
  }
}

export function xy(e: any, el: any) {
  const b = el.getBoundingClientRect();
  return [clamp((e.clientX - b.x) / b.width), clamp((e.clientY - b.y) / b.height)];
}

export function cell(e: any, el: any, m: any) {
  const [x, y] = xy(e, el);
  return [
    ((x * el.clientWidth - 46) / (el.clientWidth - 46)) * count(studioState.g),
    base(m) + rows(m) - 1 - Math.floor(y * rows(m)),
  ];
}

export function lfoPoint(e: any, el: any) {
  const [x, y] = xy(e, el);
  node(el.dataset.display!).curve[Math.round(x * (node(el.dataset.display!).curve.length - 1))] =
    1 - y * 2;
  sync();
  paint();
}
