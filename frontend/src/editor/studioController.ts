import {
  node,
  active,
  activeWorkletFocus,
  clampActiveInstrument,
  focusForGraph,
  graphForId,
  targetGraph,
  viewFor,
  cname,
  nice,
  view,
} from "./selection";
import { esc, modal, dlg, btn, $, toast } from "./dom";
import { studioState } from "./state";
import { refreshPatchMarks } from "./patchLabels";
import { editor, settings, mutation, randomize, coord } from "../views/studio";
import type { Mapping, ModuleNode } from "../engine/model";
import { types, make, ports, clamp, validate } from "../modules/modules";
import { dress, knob, openScope } from "./moduleCard";
import { panelDisplay, paint } from "./animation";
import { compare } from "../views/mixUi";
import { update, sync, checkpoint } from "./history";
import { draw } from "./draw";
import { mods } from "./routes";
import { newNames } from "./files";
import {
  extractInstrument,
  getVariationSlot,
  instrumentAt,
  isConsoleNode,
  replaceInstrument,
  setVariationSlot,
} from "../library/multiInstrument";
import { initial } from "../modules/synthesis";
import { isAnalogFilter, resolveAnalog, type AnalogConfig } from "../modules/analog";
import { publisher, play } from "./playback";
import { refreshDepths } from "./modulation";
import { renderControls } from "./transport";
import { xy } from "./patchActions";

export function macroAlias(k: string) {
  const [id, port] = k.split("."),
    n = node(id);
  return n?.t === "macro" ? " · " + esc(n.names["ABCD".indexOf(port)]) : "";
}

export function studio(title: string, body: any) {
  modal(title, body);
  dlg.classList.add("studio");
}

export function resetView() {
  studioState.chosen = "";
  studioState.group = false;
  studioState.sel = [];
  studioState.signals = {};
  studioState.phases = {};
  studioState.effective = {};
  studioState.traces = {};
  studioState.pattern = "Custom";
  studioState.scratchSelection = null;
}

export function openEditor(id: string) {
  studioState.detail = id;
  studioState.selected = -1;
  studioState.point = 1;
  studioState.netMode = "Disturb";
  showDetail();
}

export function showDetail() {
  const n = node(studioState.detail);
  let content = editor(n, btn, studioState.netMode, studioState.point);
  if (n.t === "macro") {
    const graph = graphForId(n.id);
    content +=
      "<h3>Macro banks</h3>" +
      graph.nodes
        .filter((a: any) => a.t === "macro")
        .map((a: any) => btn("bankedit:" + a.id, esc(cname(a.id)), "", a === n ? "active" : ""))
        .join("") +
      btn("newbank", "+ Bank");
    for (const [i, name] of n.names.entries()) {
      const src = n.id + "." + "ABCD"[i];
      content +=
        '<div class="row wrap"><strong>' +
        esc(name) +
        "</strong>" +
        graph.mods
          .filter((m: Mapping) => m.src === src || m.via === src)
          .map((m: Mapping) =>
            btn(
              "bankmap:" + m.dest,
              esc(nice(m.dest)) +
                (m.via === src ? " · depth" : " " + Math.round(m.depth * 100) + "%")
            )
          )
          .join("") +
        "</div>";
    }
  }
  studio(types[n.t].name, content);
  dress(n);
  if (n.t === "mycelium") dlg.classList.add("networkEditor");
  paintDetail();
}

export function paintDetail() {
  if (!$("#detail") || !node(studioState.detail)) return;
  panelDisplay($("#detail"), node(studioState.detail), true);
}

export function studioAction(a: string, k: string) {
  const n = node(studioState.detail);
  switch (a) {
    case "voice":
      studio("Instrument voices", settings(view(), btn));
      dress();
      break;
    case "compare": {
      const idx = clampActiveInstrument();
      const slot = getVariationSlot(studioState.g, idx, {
        bank: studioState.bank,
        alternate: studioState.alternate,
      });
      compare(
        instrumentAt(studioState.g, idx),
        slot.alternate,
        dlg,
        studio,
        update,
        sync,
        checkpoint
      );
      dlg.onclose = () => draw();
      break;
    }
    case "bankmap":
      mods(k);
      break;
    case "bankedit":
      openEditor(k);
      break;
    case "newbank": {
      const graph = n ? graphForId(n.id) : active();
      const id = newNames(graph)("macro");
      if (update(() => graph.nodes.push(make("macro", id)))) openEditor(id);
      break;
    }
    case "topology":
      update(() => {
        n.edges =
          k === "clear" ? [] : Array.from({ length: 31 }, (_, i) => [k === "star" ? 0 : i, i + 1]);
        if (k === "mesh") for (let i = 0; i < 24; i++) n.edges.push([i, i + 8]);
      });
      showDetail();
      break;
    case "resolution":
      update(() => {
        const old = n.curve;
        n.curve = Array.from(
          { length: +k },
          (_, i) => old[Math.round((i * (old.length - 1)) / (+k - 1))]
        );
      });
      showDetail();
      break;
    case "invert":
    case "smooth":
      update(() => {
        if (a === "invert") n.curve = n.curve.map((x: any) => -x);
        else
          n.curve = n.curve.map(
            (x: number, i: number, arr: any) => (2 * x + (arr[i - 1] ?? x) + (arr[i + 1] ?? x)) / 4
          );
      });
      showDetail();
      break;
    case "linear":
      update(() => {
        const modList = targetGraph().mods;
        delete modList[+k].transfer;
        modList[+k].curve = 1;
      });
      mods();
      break;
    case "bank": {
      const idx = clampActiveInstrument();
      const rootSlot = { bank: studioState.bank, alternate: studioState.alternate };
      const slot = getVariationSlot(studioState.g, idx, rootSlot);
      if (k !== slot.bank) {
        const old = extractInstrument(studioState.g, idx);
        const incoming = slot.alternate || old;
        checkpoint();
        replaceInstrument(studioState.g, idx, incoming);
        setVariationSlot(studioState.g, idx, { bank: k, alternate: old }, rootSlot);
        studioState.bank = rootSlot.bank;
        studioState.alternate = rootSlot.alternate;
        resetView();
        draw();
      }
      break;
    }
    case "cloneBank": {
      const idx = clampActiveInstrument();
      const rootSlot = { bank: studioState.bank, alternate: studioState.alternate };
      const slot = getVariationSlot(studioState.g, idx, rootSlot);
      checkpoint();
      setVariationSlot(
        studioState.g,
        idx,
        { bank: slot.bank, alternate: extractInstrument(studioState.g, idx) },
        rootSlot
      );
      studioState.alternate = rootSlot.alternate;
      sync();
      toast("Copied " + slot.bank + " to " + (slot.bank === "A" ? "B" : "A"));
      break;
    }
    case "mutate": {
      const inst = instrumentAt(studioState.g, clampActiveInstrument());
      studio("Constrained mutation", mutation(inst, studioState.variation, btn));
      break;
    }
    case "lockall":
    case "unlock": {
      const inst = instrumentAt(studioState.g, clampActiveInstrument());
      update(() => {
        inst.locks =
          a === "unlock"
            ? []
            : Object.keys(ports(inst, "params")).filter((p) => {
                const ownerNode = inst.nodes.find((x: ModuleNode) => x.id === p.split(".")[0]);
                return Boolean(ownerNode && !isConsoleNode(ownerNode));
              });
      });
      studio("Constrained mutation", mutation(inst, studioState.variation, btn));
      break;
    }
    case "vary": {
      dlg.close();
      const idx = clampActiveInstrument();
      const inst = instrumentAt(studioState.g, idx);
      const rootSlot = { bank: studioState.bank, alternate: studioState.alternate };
      update(() => {
        const slot = getVariationSlot(studioState.g, idx, rootSlot);
        if (!slot.alternate) {
          setVariationSlot(
            studioState.g,
            idx,
            { bank: slot.bank, alternate: extractInstrument(studioState.g, idx) },
            rootSlot
          );
          studioState.alternate = rootSlot.alternate;
        }
        inst.variations ??= [];
        inst.variations.unshift(
          Object.fromEntries(
            inst.nodes
              .filter((x: ModuleNode) => !isConsoleNode(x) && Object.keys(x.p).length > 0)
              .map((x: ModuleNode) => [x.id, { ...x.p }])
          )
        );
        inst.variations.length = Math.min(12, inst.variations.length);
        randomize(inst, studioState.variation);
      });
      toast("Variation applied to " + inst.label);
      break;
    }
    case "detail":
      openEditor(k);
      break;
    case "network":
      studioState.netMode = k;
      studioState.selected = -1;
      showDetail();
      break;
    case "ring":
    case "reseed":
      update(
        () => (n.edges = (initial("mycelium").edges as number[][]).slice(0, a === "ring" ? 32 : 44))
      );
      studioState.selected = -1;
      showDetail();
      break;
    case "dropPoint":
      if (n.points.length <= 3) break;
      update(() => {
        n.points.splice(studioState.point, 1);
        if (n.sustain >= studioState.point) n.sustain = Math.max(1, n.sustain - 1);
        n.loop = Math.min(n.loop - (n.loop >= studioState.point ? 1 : 0), n.sustain - 1);
        studioState.point = 1;
      });
      showDetail();
      break;
    default:
      return false;
  }
  return true;
}

export function setStudio(el: any) {
  const [id, key] = el.dataset.setting.split(".");
  const value =
    el.value === "true"
      ? true
      : el.value === "false"
        ? false
        : el.value !== "" && Number.isFinite(+el.value)
          ? +el.value
          : el.value;
  if (el.nextElementSibling?.tagName === "OUTPUT") el.nextElementSibling.textContent = value;
  const n = node(studioState.detail);
  if (id === "variation") {
    studioState.variation = value;
    return;
  }
  if (id === "param") {
    n.p[key] = value;
    const graph = graphForId(n.id);
    publisher.knob(studioState.work, n.id, key, value, focusForGraph(graph));
    refreshPatchMarks(graph);
    const el = $('[data-knob="' + n.id + "." + key + '"]');
    if (el) el.outerHTML = knob(n, key);
    refreshDepths();
  } else {
    if (id === "weight") n.edges[key][2] = value;
    else if (id === "tune") {
      n.tuning ??= {};
      n.tuning[key] = value;
    } else if (id === "curve") n.points[studioState.point][2] = value;
    else {
      const to =
        id === "node"
          ? n
          : id === "settings"
            ? active().settings
            : id === "bus"
              ? studioState.g.bus
              : [studioState.g, ...studioState.g.layers].find((x) => x.track === id);
      to[key] = value;
      if (key === "sustain") n.loop = Math.min(n.loop, n.sustain - 1);
    }
    sync();
  }
  renderControls();
  paintDetail();
  paint();
}

function buildNextAnalog(n: ModuleNode, subKey: string, t: HTMLInputElement): AnalogConfig {
  const base = resolveAnalog(n.analog, isAnalogFilter(n.t));
  const next: AnalogConfig = {
    on: base.on,
    tol: base.tol,
    drift: base.drift,
    warmth: base.warmth,
  };
  if (isAnalogFilter(n.t)) next.circuit = base.circuit;
  if (n.t === "filter") next.track = base.track;
  if (subKey === "on") next.on = Boolean(t.checked);
  else if (subKey === "circuit") next.circuit = t.value as AnalogConfig["circuit"];
  else {
    const unit = clamp(Math.round(+t.value), 0, 100) / 100;
    if (subKey === "tol") next.tol = unit;
    else if (subKey === "drift") next.drift = unit;
    else if (subKey === "warmth") next.warmth = unit;
    else if (subKey === "track") next.track = unit;
  }
  return next;
}

function applyScopeAnalog(t: HTMLInputElement): boolean {
  const n = node(studioState.scopeId);
  const subKey = t.dataset.setting!.slice("scope.analog_".length);
  const nextAnalog = buildNextAnalog(n, subKey, t);
  update(() => {
    n.analog = nextAnalog;
  });
  openScope(studioState.scopeId);
  return true;
}

function applyScopeDesc(t: HTMLInputElement): boolean {
  const n = node(studioState.scopeId);
  const clean = String(t.value ?? "")
    .trim()
    .slice(0, 40);
  update(() => {
    if (clean) n.desc = clean;
    else delete n.desc;
  });
  openScope(studioState.scopeId);
  return true;
}

export function studioChange(t: any) {
  if (t.dataset.setting === "distribution") {
    const inst = instrumentAt(studioState.g, clampActiveInstrument());
    update(() => (inst.distribution = t.value));
    return true;
  }
  if (t.dataset.limit) {
    checkpoint();
    active().limits ??= {};
    const a = (active().limits[t.dataset.limit] ??= [0, 100]),
      j = +t.dataset.end;
    t.value = a[j] = clamp(+t.value, j ? a[0] : 0, j ? 100 : a[1]);
    return true;
  }
  if (t.dataset.setting === "scope.desc") return applyScopeDesc(t);
  if (t.dataset.setting?.startsWith("scope.analog_")) return applyScopeAnalog(t);
  if (t.dataset.setting?.startsWith("scope.")) {
    const key = t.dataset.setting.split(".")[1];
    const value = ["scope", "domain"].includes(key)
      ? t.value
      : key === "all"
        ? t.value === "true"
        : key === "cents"
          ? clamp(Math.round(+t.value), 0, 100)
          : Number(t.value);
    const n = node(studioState.scopeId),
      scopeGraph = graphForId(studioState.scopeId),
      next = { ...n };
    if (["count", "cents"].includes(key))
      next.local = { count: 1, cents: 10, ...n.local, [key]: value };
    else next[key] = value;
    try {
      validate({
        ...viewFor(scopeGraph),
        nodes: scopeGraph.nodes.map((x: any) => (x === n ? next : x)),
      });
    } catch (e: any) {
      openScope(studioState.scopeId);
      $("#scopeError").textContent = e.message;
      return true;
    }
    update(() => Object.assign(n, next));
    openScope(studioState.scopeId);
    return true;
  }
  if (t.id === "trackName") {
    checkpoint();
    active().label = active().name = t.value.trim() || "Instrument";
    renderControls();
    return true;
  }
  if (t.dataset.lock) {
    checkpoint();
    active().locks = t.checked
      ? [...active().locks, t.dataset.lock]
      : active().locks.filter((x: any) => x !== t.dataset.lock);
    return true;
  }
  if (t.dataset.macro) {
    checkpoint();
    node(studioState.detail).names[+t.dataset.macro] = t.value.trim() || "ABCD"[+t.dataset.macro];
    draw();
    return true;
  }
  if (t.dataset.setting) {
    if (t.type !== "range") {
      checkpoint();
      setStudio(t);
      if (t.dataset.setting.startsWith("node.")) showDetail();
      if (t.dataset.setting.startsWith("settings.")) draw();
    }
    return true;
  }
  return false;
}

export function detailDown(e: any, el: any) {
  const n = node(studioState.detail),
    [x, y] = xy(e, el);
  if (n.t === "mycelium") {
    let idx = -1,
      best = 23;
    for (let i = 0; i < 32; i++) {
      const [a, b] = coord(i),
        dist = Math.hypot((a - x) * el.clientWidth, (b - y) * el.clientHeight);
      if (dist < best) {
        idx = i;
        best = dist;
      }
    }
    if (idx < 0) return;
    if (studioState.netMode === "Disturb") {
      studioState.selected = idx;
      if (!studioState.run) {
        studioState.run = true;
        play().then(() =>
          studioState.work?.port.postMessage({
            disturb: [studioState.detail, idx, activeWorkletFocus()],
          })
        );
      } else
        studioState.work?.port.postMessage({
          disturb: [studioState.detail, idx, activeWorkletFocus()],
        });
    } else if (studioState.netMode === "Pickup") {
      update(() => (n.pickup = idx));
      showDetail();
    } else if (studioState.selected < 0) studioState.selected = idx;
    else if (studioState.selected === idx) studioState.selected = -1;
    else {
      const edge = n.edges.findIndex(
        (pair: any) => pair.includes(studioState.selected) && pair.includes(idx)
      );
      update(() =>
        edge >= 0 ? n.edges.splice(edge, 1) : n.edges.push([studioState.selected, idx])
      );
      studioState.selected = -1;
      showDetail();
    }
    paintDetail();
    return;
  }
  if (n.t !== "mseg" && !(n.t === "lfo" && n.mode === "Draw")) return;
  checkpoint();
  if (n.t === "mseg") {
    const pts = n.points;
    studioState.point = pts.findIndex((p: any) => Math.abs(p[0] - x) < 0.023);
    if (studioState.point < 0) {
      if (pts.length >= 64) {
        studioState.point = 1;
        return;
      }
      studioState.point = pts.findIndex((p: any) => p[0] > x);
      pts.splice(studioState.point, 0, [x, clamp((0.92 - y) / 0.84), 1]);
      if (n.sustain >= studioState.point) n.sustain++;
      if (n.loop >= studioState.point) n.loop++;
    }
  }
  studioState.drag = { type: "detail", el };
  el.setPointerCapture(e.pointerId);
  detailMove(e, el);
}

export function detailMove(e: any, el: any) {
  const n = node(studioState.detail),
    [x, y] = xy(e, el);
  if (n.t === "mseg") {
    const a = n.points,
      p = a[studioState.point];
    if (studioState.point > 0 && studioState.point < a.length - 1)
      p[0] = clamp(x, a[studioState.point - 1][0] + 0.006, a[studioState.point + 1][0] - 0.006);
    p[1] = clamp((0.92 - y) / 0.84);
  } else {
    const i = Math.round(x * (n.curve.length - 1)),
      old = studioState.drag.prev ?? i;
    for (let j = Math.min(i, old); j <= Math.max(i, old); j++) n.curve[j] = 1 - 2 * y;
    studioState.drag.prev = i;
  }
  sync();
  paintDetail();
}
