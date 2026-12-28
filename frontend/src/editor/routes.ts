import { ports } from "../modules/modules";
import { viewFor, nice, targetGraph, node, val, param, wireColor } from "./selection";
import { domains, routeRange } from "../engine/bindings";
import { macroAlias } from "./studioController";
import { cardinality } from "./moduleCard";
import { studioState } from "./state";
import { dlg, btn, modal, icon } from "./dom";
import { defaultPosition } from "../engine/values";
import { help } from "../components/hints";
import { signalType } from "../views/views";
import { dressPanel } from "../components/panelControls";
import { checkpoint } from "./history";

export function options(which: any, current: any) {
  const table = ports(viewFor(targetGraph()), which);
  return Object.keys(table)
    .filter((k) => which !== "outputs" || !domains[table[k]].structured)
    .map(
      (k) =>
        '<option value="' +
        k +
        '" ' +
        (k === current ? "selected" : "") +
        ">" +
        nice(k) +
        macroAlias(k) +
        " · " +
        cardinality(k) +
        "</option>"
    )
    .join("");
}

export function mods(
  key = studioState.target,
  requested = dlg.open && dlg.classList.contains("routing") && studioState.target === key
    ? studioState.chosenRoute
    : -1
) {
  studioState.target = key;
  const graph = targetGraph(),
    out = ports(viewFor(graph), "outputs"),
    routes = graph.mods;
  const indices = routes
    .map((m: any, i: any) => i)
    .filter((i: any) => !key || routes[i].dest === key);
  const i = (studioState.chosenRoute = indices.includes(requested)
    ? requested
    : (indices[0] ?? -1));
  const m = routes[i];
  const title = key ? nice(key) : "Modulation routes";
  const value = key ? node(key.split(".")[0]).p[key.split(".")[1]] : 0;
  const base = key
    ? `<div class="modBase"><small>${cardinality(key)}</small><label>Base <input id="baseline" data-default="${defaultPosition(param(key))}" type="range" value="${value}" min="0" step="0.001" max="1"></label><b id="val">${val(param(key), value)}</b><div class="grow"></div>${btn("automate", "Automate", "Automation")}${btn("routes", "All routes", "Modulation")}</div>`
    : "";
  const list = indices
    .map((j: any) => {
      const r = routes[j];
      return `<button data-do="pickRoute:${j}" aria-pressed="${j === i}" style="--src:${wireColor(r.src)}"><i></i><span>${nice(r.src)}<small>${key ? cardinality(r.src) : nice(r.dest)}</small></span><b ${j === i ? 'id="routeDepth"' : ""}>${Math.round(100 * r.depth)}%</b></button>`;
    })
    .join("");
  let editor = '<div class="modEmpty">Choose Add route to connect a modulation source.</div>';
  if (m) {
    const type = out[m.src],
      [a, b] = routeRange(m, type);
    const number = (
      field: string,
      title: string,
      v: number,
      reset: number,
      min: number,
      max: number
    ) =>
      `<label>${title}<input type="number" data-field="${field}" data-default="${reset}" min="${min}" max="${max}" value="${v}"></label>`;
    const menu = (field: any, title: string, items: any, current: any) =>
      `<label>${title}<select data-field="${field}">${Object.entries<any>(items)
        .map(
          ([k, name]) =>
            `<option value="${k}" ${k === String(current) ? "selected" : ""}>${name}</option>`
        )
        .join("")}</select></label>`;
    const range =
      type === "pitch"
        ? number("center", "Center · MIDI", a, 60, 0, 127) +
          number("span", "Span · ± st", b, 60, 1, 127)
        : type === "velocity"
          ? number("low", "Min velocity", Math.round(127 * a), 0, 0, 126) +
            number("high", "Max velocity", Math.round(127 * b), 127, 1, 127)
          : "";
    const depth = Math.round(m.depth * 100);
    editor = `<div class="lane modEdit" data-mod="${i}" style="--src:${wireColor(m.src)}">
    <div class="modPath"><label>Source<select data-field="src">${options("outputs", m.src)}</select></label>
    ${key ? "" : `<label>Destination<select data-field="dest">${options("params", m.dest)}</select></label>`}
    ${btn("rmMod:" + i, "", "trash", "ghost", "Delete route")}</div>
    <label class="modDepth">Depth<input type="range" min="-100" max="100" value="${depth}" data-field="depth"><b>${depth}%</b></label>
    <div class="modShape"><div><div class="row"><strong>Response</strong><div class="grow"></div>${btn("linear:" + i, "", "undo", "ghost", "Reset to linear")}</div>
    <canvas aria-label="Draw modulation response" data-response="${i}" width="528" height="272" ${help({ title: "Response", body: "Drag to draw. The dot follows the input before depth is applied. Choose a curve to replace a drawing." })}></canvas>
    <div class="modAxis"><span>${domains[type].range[0]}</span>${signalType[type]}<span>${domains[type].range[1]}</span></div></div>
    <div class="modFields">${menu("curve", "Curve", { 1: "Linear", 2: "Quadratic", 3: "Cubic", 0.5: "Square root", ...(m.transfer ? { drawn: "Drawn" } : {}) }, m.transfer ? "drawn" : m.curve)}
    ${menu("polarity", "Polarity", { native: "Native", positive: "Unipolar", bipolar: "Bipolar" }, m.polarity ?? "native")}
    <label ${help({ title: "Depth multiplier", body: "Multiply the route depth by a second signal." })}>Depth multiplier<select data-field="via"><option value="">Constant</option>${options("outputs", m.via)}</select></label></div></div>
    <div class="modLimits">${range}${number("slew", "Slew · ms", m.slew ?? 0, 0, 0, 3000)}</div>
    <div class="modRead">${cardinality(m.dest)}<output data-polyread="${m.dest}"></output></div></div>`;
  }
  modal(
    title,
    base +
      `<div class="modSplit"><div class="modList"><div class="row"><small>Routes · ${indices.length}</small><div class="grow"></div>${btn("addmod", "Add route", "add", "soft")}</div>${list}</div>${editor}</div>`
  );
  dlg.classList.add("routing");
  dressPanel(dlg, {
    icon,
    checkpoint,
    color: m ? wireColor(m.src) : "#9fe9c4",
    symbol: "Modulation",
    format: (_: any, x: any) => val(param(key), x),
  });
  dlg.querySelector(".modList [aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
}
