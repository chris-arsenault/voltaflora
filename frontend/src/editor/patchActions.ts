import { modal, dlg, esc, btn, toast, $, all } from "./dom";
import { stereoFx } from "../modules/stereoFx";
import { browser } from "../components/soundBrowser";
import { active, nice, folded, cname, wireColor, view, node } from "./selection";
import { studioState } from "./state";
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
import type { Lane } from "../engine/model";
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

export function insertOnCable(index: number, options: any) {
  const [s, t] = active().wires[index];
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
  if (
    update(() => {
      const graph = active();
      graph.nodes = nodes;
      graph.wires = wires;
      if (fresh) lockDefaults(graph, n);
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

export function beginMove(index: number, side: number, e: any) {
  const edge = active().wires[index];
  studioState.drag = {
    type: "moveCable",
    edge,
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
    rack.querySelector('.wire[data-edge="' + d.index + '"]')?.classList.add("lifting");
    for (const jack of rack.querySelectorAll(".jack")) {
      let valid = false;
      if (jack.classList.contains("out") === (d.side === 0)) {
        try {
          valid = !!moveEnd(view(), d.index, d.side, jack.dataset.port);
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
    // Let the pointer's native popover dismissal finish before showing a new menu.
    setTimeout(() => {
      if (
        studioState.tab === "Rack" &&
        !studioState.cableMenu &&
        active().wires[d.index] === d.edge
      )
        inspectCable(d.index, e);
    }, 0);
    return;
  }
  if (!$("#rack")) return;
  const jack = nearestJack($("#rack"), e)?.closest<HTMLElement>(".jack.compatible");
  const key = jack?.dataset.port;
  choose("");
  if (!key || active().wires[d.index] !== d.edge) return;
  const wires = moveEnd(view(), d.index, d.side, key);
  if (wires) update(() => (active().wires = wires));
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
    n = node(id);
  n.p[k] = n.t === "sampler" && ["Start", "End"].includes(k) ? trim(n, k, v) : clamp(v);
  const l = active().lanes[studioState.mode].find((l: Lane) => l.dest === key && l.on);
  if (writing(l) && studioState.run && (!studioState.mode || studioState.focusPad === null)) {
    const total = count(studioState.g) * (studioState.mode ? 1 : studioState.g.bars);
    recordPoint(l, total, q(clipPos() * total), n.p[k]);
    sync();
  } else if (l) {
    toast("Base changed · automation still reading");
    sync();
  } else
    publisher.knob(
      studioState.work,
      id,
      k,
      n.p[k],
      active() === studioState.g ? null : studioState.focusPad
    );
  const control = $('[data-knob="' + key + '"]');
  if (control?.classList.contains("fader")) {
    const x = n.p[k],
      label = faderLabel(x);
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

export function choose(k: any) {
  routeOverlay($("#rack"), active().mods, null, wireColor);
  $("#rack")?.classList.remove("movingEnd");
  traceSource(null);
  studioState.chosen = k;
  if (k && globalThis.matchMedia?.("(pointer:coarse)").matches)
    toast("Tap an input or dial to connect. Tap the output again to cancel.");
  const type = ports(view(), "outputs")[k];
  for (const j of all(".jack")) {
    j.classList.remove("bad", "compatible", "snapped");
    if (k && !j.classList.contains("out")) {
      const dest = j.dataset.port;
      let ok = ports(view(), "inputs")[dest].includes(type);
      if (ok)
        try {
          resolve({
            ...view(),
            wires: active()
              .wires.filter((e: any) => e[1] !== dest)
              .concat([[k, dest]]),
          });
        } catch {
          ok = false;
        }
      j.classList.add(ok ? "compatible" : "bad");
    }
  }
  cables();
}

export function connect(el: any) {
  const j = el.closest("[data-port]"),
    k = el.closest("[data-knob]")?.dataset.knob,
    s = studioState.chosen;
  if (!s) return;
  choose("");
  if (k) {
    if (update(() => active().mods.push({ src: s, dest: k, depth: 0.2, curve: 1 })))
      toast("Mapped to " + nice(k));
    return;
  }
  if (!j || j.classList.contains("out")) return;
  const dest = j.dataset.port,
    edges = active()
      .wires.filter((e: any) => e[1] !== dest)
      .concat([[s, dest]]);
  try {
    validate({ ...view(), wires: edges });
    studioState.wire = true;
    update(() => {
      active().wires = edges;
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
