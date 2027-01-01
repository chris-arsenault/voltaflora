import type { Session, ModuleNode } from "../engine/model";
import { confirmLoad } from "../components/loadConfirm";
import { help } from "../components/hints";
import { count, beat, kit, lanes, divisions, ticks } from "../sequencing/rhythm";
import { clamp, make } from "../modules/modules";
import { safe } from "./studio";
import {
  drumLane,
  drumNumber,
  writableLane,
  addPad,
  removePad,
  rowSpan,
} from "../sequencing/drumPatterns";
import {
  cycleStepEvery,
  drumMarksMarkup,
  everySubLaneMarkup,
  expressionStemMarkup,
  formatDragTag,
  formatLaneValue,
  formatStepReadout,
  humanizeChannelTagMarkup,
  humanizeControlMarkup,
  stepTileHelpAttr,
  stepTileHelpData,
  stepTileMarkup,
} from "./drumSculpt";
import { createDrumGestures, type DrumLaneCopy } from "./drumGestures";
import { drumCircleMarkup } from "./drumCircleMarkup";
import { DrumCircleController } from "./drumCircleGestures";
import { CIRCLE_CX, CIRCLE_CY } from "./drumCircleGeom";
import { resetCirclePolyMemory } from "./drumCirclePolyVel";
import { clearTransientAccentHud } from "./drumCircleOverlays";
import { saveUiViewState } from "../storage/uiViewState";

const names = ["Kick", "Snare", "Closed hat", "Open hat", "Low tom", "Clap", "Rim", "Trigger"];
const colors = [
  "#ff9b78",
  "#ffcf80",
  "#93dfbc",
  "#6ecece",
  "#81bdfa",
  "#c0a3fa",
  "#f296b9",
  "#b9c7d0",
];
const glyphs = [
  "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 7a5 5 0 1 0 5 5M12 12l4-4",
  "M2 7h20v10H2zM2 10h20M2 14h20M6 7v10m12-10v10M9 3l5 4",
  "M2 11l7-3h6l7 3zM2 14h20M12 5v3m0 6v6M8 20h8",
  "M2 9l7-3h6l7 3zM2 15h20M12 3v3m0 3v12M8 21h8",
  "M3 7c0-5 18-5 18 0s-18 5-18 0v10c0 5 18 5 18 0V7M8 11v9m8-9v9",
  "M4 10v4m4-8v12m4-15v18m4-15v12m4-8v4",
  "M4 18L17 5M7 20 20 7M3 6l3 2m1-5 2 3",
  "M2 18h4V6h6v12h6V6h4",
];
const icon = (d: any) => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>';
const knobs = icon("M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z");
const close = icon("M5 5l14 14M5 19 19 5");
const axisTabs: ReadonlyArray<readonly [string, string]> = [
  ["Velocity", "Velocity"],
  ["Ratchets", "Ratchets"],
  ["Nudge", "Timing"],
  ["Chance", "Chance"],
];
const axes: Record<string, any> = {
  Velocity: { key: "vel", min: 1 / 127, max: 1, def: 1, label: (v: number) => Math.round(v * 127) },
  Chance: { key: "chance", min: 0, max: 100, def: 100, label: (v: any) => v + "%" },
  Ratchets: { key: "repeat", min: 1, max: 8, def: 1, label: (v: any) => "×" + v },
  Nudge: {
    key: "shift",
    min: -240,
    max: 240,
    def: 0,
    label: (v: number) => (v > 0 ? "+" : "") + v + " ticks",
  },
};
const flamChoices: Array<[string, string]> = [
  ["0", "Off"],
  ["1", "Tight"],
  ["2", "Medium"],
  ["3", "Loose"],
];
const rollChoices: Array<[string, string]> = [
  ["even", "Even"],
  ["build", "Build"],
  ["fade", "Fade"],
  ["rush", "Rush"],
  ["bounce", "Bounce"],
  ["rise", "Rise"],
];
const everyChoices: Array<[string, string]> = [
  ["", "Always"],
  ["1:2", "1 of 2"],
  ["2:2", "2 of 2"],
  ["1:3", "1 of 3"],
  ["2:3", "2 of 3"],
  ["3:3", "3 of 3"],
  ["1:4", "1 of 4"],
  ["2:4", "2 of 4"],
  ["3:4", "3 of 4"],
  ["4:4", "4 of 4"],
  ["1:8", "1 of 8"],
  ["4:8", "4 of 8"],
  ["8:8", "8 of 8"],
];
function everyOptionsFor(current?: string): Array<[string, string]> {
  if (!current || everyChoices.some(([k]) => k === current)) return everyChoices;
  return [...everyChoices, [current, current]];
}
// Relative drags always use the original lock. A sweep past either limit
// can reverse, and returning to the start preserves an unsnapped value.
function hitDragValue(axis: any, initial: any, dy: any) {
  const base = initial ?? axis.def;
  if (dy === 0) return base;
  const value = clamp(base - (dy * (axis.max - axis.min)) / 120, axis.min, axis.max);
  return axis.key === "vel" ? Math.round(value * 127) / 127 : Math.round(value);
}
function hitGesture({ button, shiftKey }: any, on: any, graph: any) {
  if (button === 2) return on ? "modulate" : "select";
  if (shiftKey) return "erase";
  if (graph) return "graph";
  return "paint";
}
const ui: Record<string, any> = {};
export function resetDrums() {
  resetCirclePolyMemory();
  clearTransientAccentHud();
  Object.assign(ui, {
    mode: "grid",
    gesture: "Paint",
    lane: 0,
    tick: 0,
    axis: "Velocity",
    open: null,
    top: 0,
    left: 0,
  });
}
export function setDrumViewMode(mode: "grid" | "circle") {
  ui.mode = mode;
}
export function getDrumViewMode(): "grid" | "circle" {
  return ui.mode === "circle" ? "circle" : "grid";
}
resetDrums();
const options = (list: any, active: any) =>
  list
    .map((a: any) => {
      const [key, name] = Array.isArray(a) ? a : [a, a];
      return (
        '<option value="' +
        safe(key) +
        '" ' +
        (String(active) === String(key) ? "selected" : "") +
        ">" +
        safe(name) +
        "</option>"
      );
    })
    .join("");
const select = (label: string, attr: any, list: any, value: any) =>
  '<select aria-label="' + label + '" ' + attr + ">" + options(list, value) + "</select>";
const action = (k: any, label: string, title = label, attrs = "") =>
  '<button data-dm="' +
  k +
  '" title="' +
  title +
  '" aria-label="' +
  title +
  '" ' +
  attrs +
  ">" +
  label +
  "</button>";
const label = (g: Session, i: any) => safe(g.kit?.pads[i]?.patch.name ?? names[g.drums[i].sound]);
const color = (g: Session, i: any) => "--pad:" + colors[g.drums[i].sound];
const empty = () => ({ hits: [], steps: {} });
const dataFor = (g: any, bar: number, i: any) => drumLane(g, drumNumber(g, bar), i) || empty();
const order = (a: any, b: any) => a - b;
function intervals(row: any, data: any, g: any) {
  const len = rowSpan(row, count(g)) * 6,
    step = divisions[row.division];
  const t = new Set<number>(data.hits.filter((v: any) => v < len));
  for (let i = 0; i < len; i += step) t.add(i);
  return [...t].sort(order);
}
function cells(g: Session, i: any, data: any, total: number, plot = false) {
  const row = g.drums[i],
    unit = beat(g) * 6,
    len = rowSpan(row, count(g)) * 6,
    ts = intervals(row, data, g),
    hits = new Set(data.hits);
  return ts
    .map((t, j) => {
      const end = ts[j + 1] ?? len,
        on = hits.has(t),
        lock = data.steps?.[t];
      const style =
        "left:" +
        (t / total) * 100 +
        "%;width:" +
        ((end - t) / total) * 100 +
        "%;--v:" +
        (lock?.vel ?? 1);
      const padName = label(g, i);
      const name = padName + " · step " + (j + 1);
      const stepHelp = plot ? "" : stepTileHelpAttr(padName, j + 1, on, lock);
      return `<button class="${plot ? "dmLevel" : "dmStep"}${Math.floor(t / unit) % 2 ? " alt" : ""}${t % unit === 0 ? " down" : ""}${!plot && on && (lock?.flam || 0) > 0 ? " flam" : ""}${i === ui.lane && ui.tick === t ? " chosen" : ""}" data-tick="${t}" data-index="${j + 1}" aria-label="${name + (plot ? " · " + ui.axis : "")}" aria-pressed="${on}" style="${style}"${stepHelp}>${plot ? expressionStemMarkup(ui.axis, on, lock, t) : stepTileMarkup(on, lock)}</button>`;
    })
    .join("");
}
const pad = (n: any) => String(n).padStart(2, "0");
const soundOptions = kit.map((s, i) => [i, s]);
function drawer(g: Session, bar: number) {
  if (!ui.open) return "";
  const { lane: i, tick: t } = ui,
    row = g.drums[i],
    hit = dataFor(g, bar, i).steps?.[t] || {};
  const number = (k: any, value: any, min: number, max: number, step = 1) =>
    `<input type="number" data-prop="${k}" value="${value}" min="${min}" max="${max}" step="${step}">`;
  const field = (l: any, input: any) => "<label>" + l + input + "</label>";
  const list = (k: any, l: any, choices: any, v: any) =>
    field(l, select(l, 'data-prop="' + k + '"', choices, v));
  const sound = action("patch", "Edit rack", "Edit pad instrument");
  const padFields =
    sound +
    list("division", "Grid", Object.keys(divisions), row.division) +
    field("MIDI pitch", number("pitch", row.pitch ?? 36, 0, 127)) +
    field("Cycle in bars", number("bars", row.bars || 1, 1, 16)) +
    field("Length in 16ths", number("span", row.span || 0, 0, (row.bars || 1) * count(g), 0.25)) +
    field("Humanize %", number("human", row.human ?? 0, 0, 100)) +
    "<p>Length 0 uses the full cycle. Edit the instrument and gate length in the rack.</p>" +
    (i >= 3
      ? action("remove", "Remove pad", "Remove this pad across all patterns")
      : "<p>Also triggers the " + lanes[i] + " output on Clip modules.</p>");
  const hitFields =
    (g.kit?.pads[i]?.patch.nodes.some((n: ModuleNode) => n.t === "sampler")
      ? list("sound", "Sample lock", [["", "Follow sampler"], ...soundOptions], hit.sound ?? "")
      : "") +
    field("Pitch lock", number("pitch", hit.pitch ?? "", 0, 127)) +
    field("Velocity", number("vel", Math.round((hit.vel ?? 1) * 127), 1, 127)) +
    field("Chance %", number("chance", hit.chance ?? 100, 0, 100)) +
    list("every", "Every", everyOptionsFor(hit.every), hit.every ?? "") +
    list("flam", "Flam", flamChoices, String(hit.flam ?? 0)) +
    field("Ratchets", number("repeat", hit.repeat ?? 1, 1, 8)) +
    list("roll", "Roll shape", rollChoices, hit.roll ?? "even") +
    field("Nudge in ticks", number("shift", hit.shift ?? 0, -240, 240)) +
    "<p>Pitch affects routed notes. Blank locks follow the pad.</p>" +
    action("reset", "Reset hit");
  return `<aside class="dmDrawer"><div><strong>${label(g, i)} · ${ui.open === "pad" ? "Pad" : "Hit"}</strong>${action("close", close, "Close settings")}</div>${ui.open === "pad" ? padFields : hitFields}</aside>`;
}
const templates: Record<string, any> = {
  "Four on the floor": [[0, 4, 8, 12], [4, 12], [0, 2, 4, 6, 8, 10, 12, 14], [6, 14], [], [12]],
  "Broken beat": [
    [0, 3, 6, 10, 11],
    [4, 12, 15],
    [0, 2, 3, 5, 6, 8, 10, 13, 14],
    [7],
    [11],
    [4, 12],
    [9],
  ],
  "Half-time": [[0, 2, 7, 11], [8], [0, 2, 4, 6, 8, 10, 12, 13, 14, 15], [5], [14, 15], [8]],
  "Two-step": [[0, 6, 10], [4, 12], [0, 2, 3, 6, 8, 10, 11, 14, 15], [2, 10], [], [4], [7, 13]],
};
export function applyBeat(g: Session, bar: number, k: any) {
  const seen = new Set();
  g.drums.forEach((row, i) => {
    if (seen.has(row.sound) || row.target || row.sound === 7) return;
    seen.add(row.sound);
    const data = writableLane(g, bar, i),
      len = 6 * rowSpan(row, count(g));
    data.hits = [];
    data.steps = {};
    for (let base = 0; base < len; base += 96)
      for (const step of templates[k][row.sound] || []) {
        const t = base + step * 6;
        if (t >= len) continue;
        data.hits.push(t);
        data.steps[t] = {
          vel:
            row.sound === 2 ? (step % 2 ? 0.35 : step % 4 ? 0.76 : 0.56) : step % 2 ? 0.61 : 0.91,
        };
      }
  });
}
function selectedStep(g: Session, data: any) {
  const idx = intervals(g.drums[ui.lane], data, g).indexOf(ui.tick);
  return formatStepReadout(
    label(g, ui.lane),
    idx + 1,
    data.hits.includes(ui.tick),
    data.steps?.[ui.tick]
  );
}
type DrumLaneData = DrumLaneCopy;
function plotClassName(axis: string): string {
  if (axis === "Nudge") return "dmPlot bipolar";
  if (axis === "Velocity") return "dmPlot vel";
  return "dmPlot";
}
function axisDisplayName(axis: string): string {
  return axis === "Nudge" ? "Timing" : axis;
}
function drumStatusHtml(g: Session, i: number, data: DrumLaneData, human: number): string {
  const active = data.hits.includes(ui.tick);
  const lock = data.steps?.[ui.tick];
  const helpAttr = help({
    title: "Drum steps",
    tag: axisDisplayName(ui.axis),
    gestures: [
      ["Outer rim (× · fl · : · |)", "Click or drag Ratchet/Roll, Flam, Every & Nudge on the tile"],
      ["Live pins (○ · ◆)", "Drag sculpted Ratchet crest or Flam spacing · Right-click clear"],
      ["Click / Shift+click body", "Paint or select hit · Erase hit"],
      ["Velocity lane", "Drag stems · Click › Accent · Sweep open space for ramp (< / >)"],
      ["Bottom bar", "Toggle Accent, Flam, Ratchet, Roll, Every · Drag Humanize"],
    ],
  });
  return `<div class="dmStatus">${drumMarksMarkup(active, lock)}<span class="dmInfo">${selectedStep(g, data)}</span><div class="grow"></div>${humanizeControlMarkup(i, human)}${action(
    "audition",
    icon("M6 3v18l14-9z"),
    "Audition selected hit"
  )}${action("hit", knobs, "Hit details")}<span class="dmHelp" tabindex="0" ${helpAttr} aria-label="Drum editing shortcuts">?</span></div>`;
}
function subLaneHtml(g: Session, i: number, data: DrumLaneData, total: number): string {
  if (ui.axis !== "Chance") return "";
  const row = g.drums[i];
  const len = rowSpan(row, count(g)) * 6;
  const ts = intervals(row, data, g);
  const hits = new Set(data.hits);
  return `<div class="dmSubLane">${everySubLaneMarkup(ts, len, total, hits, data.steps, ui.tick)}</div>`;
}
function applyRollProp(hit: Record<string, unknown>, v: string): void {
  if (v === "even") delete hit.roll;
  else {
    hit.roll = v;
    if (Number(hit.repeat ?? 1) < 2) hit.repeat = 4;
  }
}
function applyOptionalIntProp(
  target: Record<string, unknown>,
  k: string,
  num: number,
  max: number
): void {
  const val = clamp(Math.round(num), 0, max);
  if (val) target[k] = val;
  else delete target[k];
}
function applyHitPropEdit(hit: Record<string, unknown>, k: string, v: string, num: number): void {
  if (k === "roll") return applyRollProp(hit, v);
  if (k === "flam") return applyOptionalIntProp(hit, "flam", num, 3);
  if (k === "every") {
    if (v) hit.every = v;
    else delete hit.every;
    return;
  }
  if (v === "") delete hit[k];
  else hit[k] = k === "vel" ? num / 127 : Math.round(num);
}
function applyPadPropEdit(row: Record<string, unknown>, k: string, v: string, num: number): void {
  if (k === "insert") {
    row.insert = v ? [make(v)] : [];
    return;
  }
  if (k === "target" || k === "division") {
    row[k] = v;
    return;
  }
  if (k === "span") {
    if (num) row.span = Math.max(0.25, Math.round(num * 4) / 4);
    else delete row.span;
    return;
  }
  if (k === "human") return applyOptionalIntProp(row, "human", num, 100);
  row[k] = k === "level" ? num : Math.round(num);
  if (k === "bars") delete row.span;
}
function drumRulerHtml(g: Session, total: number, unit: number): string {
  return Array.from(
    { length: Math.ceil(total / unit) },
    (_, j) =>
      '<span style="left:' +
      ((j * unit) / total) * 100 +
      '%">' +
      (total > ticks(g) ? 1 + Math.floor(j / g.meter[0]) + "." : "") +
      (1 + (j % g.meter[0])) +
      "</span>"
  ).join("");
}
function drumModeToggleHtml(isCircle: boolean): string {
  return (
    `<div class="dmModeToggle" role="group" aria-label="Drum editor layout">` +
    action("view:grid", "Grid", "Linear step grid", 'aria-pressed="' + !isCircle + '"') +
    action(
      "view:circle",
      "Circle",
      "Concentric Euclidean circle",
      'aria-pressed="' + isCircle + '"'
    ) +
    `</div>`
  );
}
function drumBodyHtml(
  g: Session,
  bar: number,
  i: number,
  isCircle: boolean,
  ruler: string,
  lanes: string
): string {
  if (isCircle) {
    return drumCircleMarkup({
      g,
      bar,
      selectedLane: i,
      selectedTick: ui.tick,
      colors,
      glyphs,
      knobsIcon: knobs,
      padLabel: (idx) => label(g, idx),
    });
  }
  const touchBtns = ["Paint", "Erase", "Adjust", "Pan"]
    .map((k) =>
      action(
        k,
        k,
        k === "Adjust" ? "Drag up or down to adjust " + ui.axis : k,
        'aria-pressed="' + (ui.gesture === k) + '"'
      )
    )
    .join("");
  return `<div class="dmTouch">${touchBtns}</div>
  <div class="dmViewport"><div class="dmBoard">
    <div class="dmBar"><div class="dmChannel"><span>Channel</span><span>Grid</span></div><div class="dmRuler">${ruler}</div></div>
    ${lanes}
  </div></div>`;
}
function updateCircleFrame(
  stage: HTMLElement,
  live: boolean,
  playing: boolean,
  absolute: number,
  pads: ReadonlyArray<{ flash?: boolean }> | undefined
): void {
  for (const ring of stage.querySelectorAll<SVGGElement>("[data-cring]")) {
    const idx = Number(ring.dataset.cring);
    ring.classList.toggle("lit", !!(playing && pads?.[idx]?.flash));
  }
  const ph = stage.querySelector(".dcPlayhead") as SVGGElement | null;
  if (!ph) return;
  ph.toggleAttribute("hidden", !live);
  if (live) {
    const deg = (((absolute % 1) + 1) % 1) * 360;
    ph.setAttribute("transform", `rotate(${deg.toFixed(2)} ${CIRCLE_CX} ${CIRCLE_CY})`);
  }
}
export function drumMarkup(g: Session, bar: number) {
  ui.lane = clamp(ui.lane, 0, g.drums.length - 1);
  const { lane: i } = ui,
    data = dataFor(g, bar, i),
    row = g.drums[i];
  if (!intervals(row, data, g).includes(ui.tick)) ui.tick = 0;
  const total = Math.max(...g.drums.map((r) => rowSpan(r, count(g)) * 6), ticks(g));
  const unit = beat(g) * 6,
    number = drumNumber(g, bar),
    solo = g.drums.some((r) => r.solo);
  const width =
    (total / Math.min(6, ...g.drums.map((d) => divisions[d.division]))) *
    (globalThis.matchMedia?.("(pointer:coarse), (max-width:740px)").matches ? 32 : 19);
  const ruler = drumRulerHtml(g, total, unit);
  const lanes = g.drums
    .map((r, j) => {
      const lane = dataFor(g, bar, j),
        name = label(g, j);
      return `<div class="dmRow${i === j ? " selected" : ""}${r.muted || (solo && !r.solo) ? " silent" : ""}" data-lane="${j}" style="${color(g, j)}">
   <div class="dmChannel">
     ${action("audition", icon(glyphs[r.sound]) + "<span>" + name + "</span>", "Audition " + name, 'class="dmPad"')}
     ${humanizeChannelTagMarkup(Number(r.human ?? 0))}
     ${action("mute", "M", "Mute " + name, 'aria-pressed="' + !!r.muted + '"')}
     ${action("solo", "S", "Solo " + name, 'aria-pressed="' + !!r.solo + '"')}
     ${select(name + " division", 'data-grid="' + j + '"', Object.keys(divisions), r.division)}
     ${action("pad", knobs, name + " pad settings")}
   </div>
   <div class="dmCells">${cells(g, j, lane, total)}<span class="dmLine" hidden></span><span class="dmTileTag" hidden></span></div>
   </div>`;
    })
    .join("");
  const isCircle = ui.mode === "circle";
  return `<div class="dmPanel${isCircle ? " circleMode" : ""}" data-gesture="${ui.gesture}" style="${color(g, i)};--stepsW:${width}px" data-total="${total}">
  <div class="dmTools">
   <strong>${icon("M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z")} ${number ? "Beat " + pad(number) : "Rest"}</strong>
   ${drumModeToggleHtml(isCircle)}
   ${select("Load a beat", 'data-beat title="Replace this beat on built-in pads"', [["", "Load beat…"], ...Object.keys(templates)], "")}
   ${select("Set all divisions", "data-grids", [["", "All grids…"], ...Object.keys(divisions)], "")}
   ${action("more", "+ Pad", "Add pad", g.drums.length >= 32 ? "disabled" : "")}
   <div class="grow"></div>
   ${select(
     "Fill selected lane",
     "data-fill",
     [
       ["", "Fill…"],
       ["1", "Every step"],
       ["2", "Every 2"],
       ["4", "Every 4"],
       ["off", "Offbeats"],
     ],
     ""
   )}
   <div>${action("left", "‹", "Rotate lane left")}${action("right", "›", "Rotate lane right")}</div>
   ${action("clear", icon("M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"), "Clear selected lane")}
  </div>
  ${drumBodyHtml(g, bar, i, isCircle, ruler, lanes)}
  <div class="dmExpression">
    <div class="dmChart${ui.axis === "Chance" ? " hasSub" : ""}"><div class="dmLaneLabel">${select(
      "Expression",
      'data-dmaxis=""',
      axisTabs,
      ui.axis
    )}<output class="dmLaneOut">${formatLaneValue(ui.axis, data.hits.includes(ui.tick), data.steps?.[ui.tick])}</output></div>
    <div class="dmWindow"><div class="${plotClassName(ui.axis)}">${cells(g, i, data, total, true)}<div class="dmRampLayer" hidden></div><span class="dmDragTag" hidden></span></div>${subLaneHtml(g, i, data, total)}</div></div>
    ${drumStatusHtml(g, i, data, Number(row.human ?? 0))}
  </div>
  ${drawer(g, bar)}
 </div>`;
}

function setHit(data: any, t: any, on: any) {
  if (on) {
    if (!data.hits.includes(t)) data.hits.push(t);
    data.steps ??= {};
    return (data.steps[t] ??= {});
  }
  data.hits = data.hits.filter((x: any) => x !== t);
  if (data.steps) delete data.steps[t];
}
// Work on one lane until release. The initial hit and axis are latched
// even when the pointer crosses another step during a vertical drag.
export function hitStroke(lane: any, tick: number, axisName: any, event: any, graph = false) {
  const d = { hits: [...lane.hits], steps: structuredClone(lane.steps || {}) };
  const axis = axes[axisName],
    adding = !d.hits.includes(tick);
  const action = hitGesture(event, !adding, graph);
  const initial = d.steps[tick]?.[axis.key];
  let changed = false;
  function apply(t: any, dy: any, ratio: any) {
    const was = d.hits.includes(t);
    if (action === "erase") {
      if (was) {
        setHit(d, t, false);
        changed = true;
      }
    } else if (action === "paint") {
      if (!was) {
        setHit(d, t, true);
        changed = true;
      }
    } else if (action === "modulate") {
      const value = hitDragValue(axis, initial, dy);
      changed = value !== (initial ?? axis.def);
      const hit = setHit(d, tick, true);
      if (initial == null && !changed) delete hit[axis.key];
      else hit[axis.key] = value;
    } else if (action === "graph" && (adding || was)) {
      const raw = axis.min + clamp(ratio) * (axis.max - axis.min);
      const value = axis.key === "vel" ? Math.round(raw * 127) / 127 : Math.round(raw);
      const hit = setHit(d, t, true);
      if (!was || value !== (hit[axis.key] ?? axis.def)) {
        hit[axis.key] = value;
        changed = true;
      }
    }
  }
  return {
    d,
    action,
    adding,
    apply,
    get changed() {
      return changed;
    },
  };
}
function rotate(row: any, d: any, dir: any, g: any) {
  const len = 6 * rowSpan(row, count(g)),
    amount = dir * divisions[row.division];
  const move = (t: any) =>
    t >= len ? t : Math.round((((t + amount) % len) + len) % len) % Math.ceil(len);
  const steps: Record<string, any> = {};
  for (const t of d.hits) if (d.steps?.[t]) steps[move(t)] = d.steps[t];
  d.hits = d.hits.map(move).sort(order);
  d.steps = steps;
  ui.tick = move(ui.tick);
}
export function mountDrums(api: any, bar: number, refresh: any) {
  const { g, root, writeNotes, renderPad } = api;
  const panel = root.querySelector(".dmPanel"),
    total = +panel.dataset.total;
  const $ = (k: any) => panel.querySelector(k),
    all = (k: any) => Array.from<HTMLElement>(panel.querySelectorAll(k));
  const viewport = $(".dmViewport"),
    chart = $(".dmWindow"),
    plot = $(".dmPlot"),
    board = $(".dmBoard"),
    circleStage = $(".dcStage") as HTMLElement | null;
  const rows = all(".dmRow"),
    lines = all(".dmLine"),
    heads = all(".dmPad");
  let drag: any;
  let observer: ResizeObserver | null = null;
  if (viewport && board) {
    const align = () => {
      panel.style.setProperty("--gutter", viewport.offsetWidth - viewport.clientWidth + "px");
      const w = $(".dmRuler").offsetWidth + "px";
      plot.style.width = w;
      const sub = $(".dmSubLane");
      if (sub) sub.style.width = w;
      chart.scrollLeft = viewport.scrollLeft;
      ui.top = viewport.scrollTop;
      ui.left = viewport.scrollLeft;
    };
    viewport.scrollTop = ui.top;
    viewport.scrollLeft = ui.left;
    viewport.onscroll = align;
    observer = new ResizeObserver(align);
    observer.observe(board);
    align();
  } else {
    panel.style.setProperty("--gutter", "0px");
    plot.style.width = "100%";
    const sub = $(".dmSubLane");
    if (sub) sub.style.width = "100%";
  }
  function select(i: any) {
    if (ui.lane !== i) {
      ui.lane = i;
      ui.tick = 0;
    }
  }
  const editLane = (fn: any) =>
    writeNotes(() => fn(writableLane(g, bar, ui.lane), g.drums[ui.lane]));
  const audition = () => renderPad(ui.lane, dataFor(g, bar, ui.lane).steps?.[ui.tick]);
  function updateHumanButton(el: HTMLElement, laneIdx: number, pct: number): void {
    el.dataset.lane = String(laneIdx);
    el.classList.toggle("active", pct > 0);
    el.setAttribute("aria-label", `Humanize ${pct}%`);
    const bold = el.querySelector("b");
    if (bold) bold.textContent = `${pct}%`;
  }
  function syncCirclePlot(d: DrumLaneData) {
    if (!circleStage) return;
    plot.innerHTML =
      cells(g, ui.lane, d, total, true) +
      '<div class="dmRampLayer" hidden></div><span class="dmDragTag" hidden></span>';
  }
  function syncStepControls(d: DrumLaneData) {
    const active = d.hits.includes(ui.tick);
    const lock = d.steps?.[ui.tick] || {};
    const info = $(".dmInfo");
    if (info) info.textContent = selectedStep(g, d);
    const laneOut = $(".dmLaneOut");
    if (laneOut) laneOut.textContent = formatLaneValue(ui.axis, active, lock);
    const marks = $(".dmMarks");
    if (marks) marks.outerHTML = drumMarksMarkup(active, lock);
    const hum = $(".dmHumanCtrl") as HTMLElement | null;
    if (hum) updateHumanButton(hum, ui.lane, Number(g.drums[ui.lane].human ?? 0));
    const sub = $(".dmSubLane") as HTMLElement | null;
    if (sub && ui.axis === "Chance") {
      const row = g.drums[ui.lane];
      const len = rowSpan(row, count(g)) * 6;
      const ts = intervals(row, d, g);
      sub.innerHTML = everySubLaneMarkup(ts, len, total, new Set(d.hits), d.steps, ui.tick);
    }
    syncCirclePlot(d);
  }
  const gestures = createDrumGestures({
    panel,
    plot,
    rows,
    getAxis: () => ui.axis,
    getLane: () => ui.lane,
    getTick: () => ui.tick,
    selectLaneTick(laneIdx, tick) {
      select(laneIdx);
      ui.tick = tick;
    },
    getLaneCopy(laneIdx) {
      const src = dataFor(g, bar, laneIdx);
      return { hits: [...src.hits], steps: structuredClone(src.steps || {}) };
    },
    getPadName: (laneIdx) => label(g, laneIdx),
    getHumanize: (laneIdx) => Number(g.drums[laneIdx].human ?? 0),
    setHumanize(laneIdx, pct) {
      writeNotes(() => {
        if (pct > 0) g.drums[laneIdx].human = pct;
        else delete g.drums[laneIdx].human;
      });
    },
    commitLane(laneIdx, d, shouldAudition) {
      d.hits.sort(order);
      select(laneIdx);
      editLane((target: DrumLaneData) => Object.assign(target, d));
      if (shouldAudition && !api.isPlaying()) audition();
    },
    editCurrentStep(fn, shouldAudition) {
      editLane((d: DrumLaneData) => {
        if (d.hits.includes(ui.tick)) fn(setHit(d, ui.tick, true));
      });
      if (shouldAudition && !api.isPlaying()) audition();
    },
    syncStatus: syncStepControls,
    refresh,
  });
  const circle = circleStage
    ? new DrumCircleController({
        g,
        bar,
        panel,
        stage: circleStage,
        colors,
        getAxis: () => ui.axis,
        getLane: () => ui.lane,
        getTick: () => ui.tick,
        selectLaneTick(laneIdx, tick) {
          select(laneIdx);
          ui.tick = tick;
        },
        getLaneCopy(laneIdx) {
          const src = dataFor(g, bar, laneIdx);
          return { hits: [...src.hits], steps: structuredClone(src.steps || {}) };
        },
        getPadName: (laneIdx) => label(g, laneIdx),
        commitLane(laneIdx, d, shouldAudition) {
          d.hits.sort(order);
          select(laneIdx);
          editLane((target: DrumLaneData) => Object.assign(target, d));
          if (shouldAudition && !api.isPlaying()) audition();
        },
        setDivision(laneIdx, division) {
          select(laneIdx);
          writeNotes(() => (g.drums[laneIdx].division = division));
        },
        audition(laneIdx, tick) {
          if (!api.isPlaying()) renderPad(laneIdx, dataFor(g, bar, laneIdx).steps?.[tick]);
        },
        syncStatus: syncStepControls,
        refresh,
      })
    : null;
  function handleSubLaneEveryClick(e: MouseEvent): boolean {
    const everyEl = (e.target as HTMLElement | null)?.closest(
      "[data-every-tick]"
    ) as HTMLElement | null;
    if (!everyEl) return false;
    const tick = Number(everyEl.dataset.everyTick);
    ui.tick = tick;
    editLane((d: DrumLaneData) => {
      if (d.hits.includes(tick)) cycleStepEvery(setHit(d, tick, true), e.shiftKey);
    });
    return true;
  }
  panel.onclick = (e: any) => {
    const markEl = e.target.closest("[data-dmark]") as HTMLElement | null;
    if ((markEl && gestures.onClickMark(markEl, Boolean(e.shiftKey))) || handleSubLaneEveryClick(e))
      return;
    const b = e.target.closest("[data-dm]"),
      k = b?.dataset.dm;
    if (!b) {
      const t = e.target.closest("[data-tick]");
      if (t && !e.detail) start(t, e, true);
      return;
    }
    const lane = b.closest("[data-lane]");
    if (lane) select(+lane.dataset.lane);
    const row = g.drums[ui.lane];
    if (b.closest(".dmTouch")) {
      ui.gesture = k;
      return refresh();
    }
    if (k in axes) {
      ui.axis = k;
      return refresh();
    }
    switch (k) {
      case "view:grid":
      case "view:circle":
        ui.mode = k.split(":")[1];
        saveUiViewState({ drumView: ui.mode });
        return refresh();
      case "patch":
        return api.openPad(ui.lane);
      case "audition":
        if (lane) renderPad(ui.lane);
        else audition();
        return refresh();
      case "mute":
        return writeNotes(() => (row.muted = !row.muted));
      case "solo":
        return writeNotes(() => (row.solo = !row.solo));
      case "left":
      case "right":
        return editLane((d: any) => rotate(row, d, k === "left" ? -1 : 1, g));
      case "clear":
        ui.tick = 0;
        return editLane((d: any) => Object.assign(d, empty()));
      case "pad":
      case "hit":
        ui.open = k;
        return refresh();
      case "close":
        ui.open = null;
        return refresh();
      case "reset":
        return editLane((d: any) => {
          if (d.steps) delete d.steps[ui.tick];
        });
      case "more":
        return writeNotes(() => {
          select(
            addPad(
              g,
              [0, 1, 2, 3, 5, 4, 6].find((n) => !g.drums.some((r: any) => r.sound === n)) ?? 0
            )
          );
          ui.top = 1e6;
          ui.open = "pad";
        });
      case "remove":
        return writeNotes(() => {
          removePad(g, ui.lane);
          select(Math.max(0, ui.lane - 1));
          ui.open = null;
        });
    }
  };
  panel.onchange = (e: any) => {
    const el = e.target,
      a = el.dataset,
      v = el.value;
    if ("dmaxis" in a && v in axes) {
      ui.axis = v;
      return refresh();
    }
    if ("grid" in a) {
      select(+a.grid);
      return writeNotes(() => (g.drums[ui.lane].division = v));
    }
    if ("grids" in a && v)
      return writeNotes(() => g.drums.forEach((row: any) => (row.division = v)));
    if ("beat" in a && v) {
      el.value = "";
      const beat = drumNumber(g, bar);
      const bars = Array.from({ length: g.bars }, (_, i) => i).filter((i) =>
        beat ? drumNumber(g, i) === beat : i === bar
      );
      const where = beat ? "Drum pattern " + pad(beat) : "New drum pattern";
      return confirmLoad({
        kind: "beat",
        name: v,
        accent: "drum",
        destination: where,
        description:
          "Replaces hits on the built-in lanes in " +
          (bars.length === 1 ? "bar " : "bars ") +
          bars.map((i) => i + 1).join(", ") +
          ". Keeps the pad patches.",
        apply: () => writeNotes(() => applyBeat(g, bar, v)),
      });
    }
    if ("fill" in a && v)
      return editLane((d: any, row: any) => {
        const step = divisions[row.division],
          unit = beat(g) * 6,
          len = rowSpan(row, count(g)) * 6;
        const hits = [];
        for (let t = v === "off" ? unit / 2 : 0; t < len; t += v === "off" ? unit : step * +v)
          hits.push(t);
        d.hits = hits;
        d.steps = Object.fromEntries(hits.filter((t) => d.steps?.[t]).map((t) => [t, d.steps[t]]));
      });
    const k = a.prop;
    if (!k) return;
    if (!v && el.type === "number" && k !== "pitch") return refresh();
    const num = el.type === "number" ? clamp(+v, +el.min, +el.max) : +v;
    if (ui.open === "hit")
      return editLane((d: DrumLaneData) => applyHitPropEdit(setHit(d, ui.tick, true), k, v, num));
    writeNotes(() => applyPadPropEdit(g.drums[ui.lane], k, v, num));
  };
  function dismiss() {
    ui.open = null;
    refresh();
  }
  function outside(e: any) {
    if (ui.open && !e.target.closest(".dmDrawer")) {
      ui.open = null;
      $(".dmDrawer")?.remove();
    }
  }
  function escape(e: any) {
    if (ui.open && e.key === "Escape") dismiss();
  }
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", escape);
  const rowButtonsFor = (i: number) =>
    rows[i] ? Array.from(rows[i].querySelectorAll(".dmStep")) : [];
  // A local lane copy is committed once, including all crossed cells on fast swipes.
  function start(button: any, e: any, keyboard = false) {
    if (drag || ![0, 2].includes(e.button)) return;
    const graph = button.classList.contains("dmLevel");
    const i = graph ? ui.lane : +button.closest("[data-lane]").dataset.lane,
      t = +button.dataset.tick;
    select(i);
    ui.tick = t;
    const mode = graph || keyboard || !$(".dmTouch")?.offsetWidth ? "Paint" : ui.gesture;
    const stroke = hitStroke(
      dataFor(g, bar, i),
      t,
      ui.axis,
      mode === "Adjust" ? { button: 2 } : mode === "Erase" ? { button: 0, shiftKey: true } : e,
      graph
    );
    const { d, action, adding } = stroke;
    const buttons = rowButtonsFor(i);
    plot.innerHTML =
      cells(g, i, d, total, true) +
      '<div class="dmRampLayer" hidden></div><span class="dmDragTag" hidden></span>';
    plot.classList.toggle("bipolar", ui.axis === "Nudge");
    plot.classList.toggle("vel", ui.axis === "Velocity");
    const levels = Array.from(plot.querySelectorAll("button"));
    const rect = (graph ? plot : rows[i].querySelector(".dmCells")!).getBoundingClientRect();
    const index = +button.dataset.index - 1;
    drag = { stroke, buttons, levels, index, last: index, rect, y: e.clientY, id: e.pointerId };
    panel.style.setProperty("--pad", colors[g.drums[i].sound]);
    for (const s of all(".dmSelected")) s.innerHTML = label(g, i);
    rows.forEach((r, j) => r.classList.toggle("selected", i === j));
    for (const c of all(".chosen")) c.classList.remove("chosen");
    if (!keyboard) panel.setPointerCapture(e.pointerId);
    // Expression lane clicks apply immediately at the clicked height; grid clicks select or paint cleanly.
    if (action === "erase" || (action === "graph" && !keyboard) || (adding && action === "paint"))
      draw(index, e);
    else highlight(index);
    if (keyboard) finish();
  }
  function releaseCapture(pointerId: number): void {
    try {
      if (panel.hasPointerCapture(pointerId)) panel.releasePointerCapture(pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }
  }
  function showDragTag(levelBtn: HTMLElement, lock: Record<string, unknown> | undefined): void {
    const tag = plot.querySelector(".dmDragTag") as HTMLElement | null;
    if (!tag) return;
    tag.hidden = false;
    tag.textContent = formatDragTag(ui.axis, lock);
    const leftPct = parseFloat(levelBtn.style.left) + parseFloat(levelBtn.style.width) / 2;
    tag.style.left = `${clamp(leftPct, 5, 95)}%`;
  }
  function hideDragTag(): void {
    const tag = plot.querySelector(".dmDragTag") as HTMLElement | null;
    if (tag) tag.hidden = true;
  }
  function highlight(j: any) {
    const {
      buttons,
      levels,
      last,
      stroke: { d },
    } = drag;
    const src = buttons.length ? buttons : levels;
    for (const a of [buttons[last], levels[last]]) a?.classList.remove("chosen");
    for (const a of [buttons[j], levels[j]]) a?.classList.add("chosen");
    drag.last = j;
    ui.tick = +src[j].dataset.tick;
    syncStepControls(d);
  }
  function syncStepTileDom(
    button: HTMLElement,
    stepNum: number,
    on: boolean,
    lock: Record<string, unknown> | undefined
  ): void {
    button.innerHTML = stepTileMarkup(on, lock);
    button.classList.toggle("flam", Boolean(on && Number(lock?.flam ?? 0) > 0));
    const tipData = stepTileHelpData(label(g, ui.lane), stepNum, on, lock);
    if (tipData) button.dataset.help = JSON.stringify(tipData);
    else delete button.dataset.help;
  }
  function draw(j: any, e: any) {
    const { stroke, buttons, levels, rect, y } = drag;
    const { d, action } = stroke,
      button = buttons[j],
      level = levels[j],
      t = +(button ?? level).dataset.tick;
    stroke.apply(t, e.clientY - y, (rect.bottom - e.clientY) / rect.height);
    const lock = d.steps[t],
      on = d.hits.includes(t);
    if (button) syncStepTileDom(button, j + 1, on, lock);
    level.innerHTML = expressionStemMarkup(ui.axis, on, lock, t);
    for (const a of [button, level]) {
      if (!a) continue;
      a.setAttribute("aria-pressed", on);
      a.style.setProperty("--v", lock?.vel ?? 1);
    }
    if (on && (action === "graph" || action === "modulate")) showDragTag(level, lock);
    highlight(j);
  }
  function finish() {
    const { d, action, changed } = drag.stroke;
    drag = null;
    hideDragTag();
    if (!changed) return;
    d.hits.sort(order);
    if (
      editLane((target: any) => Object.assign(target, d)) &&
      action !== "erase" &&
      !api.isPlaying()
    )
      audition();
  }
  panel.oncontextmenu = (e: any) => {
    if (!e.target.closest("input,select")) e.preventDefault();
  };
  panel.ondblclick = (e: MouseEvent) => {
    if (circle?.onDoubleClick(e)) return;
    const hum = (e.target as Element | null)?.closest(
      '[data-dsculpt="human"]'
    ) as HTMLElement | null;
    if (!hum) return;
    const laneIdx = Number(hum.dataset.lane);
    writeNotes(() => {
      delete g.drums[laneIdx].human;
    });
  };
  panel.onwheel = (e: WheelEvent) => {
    circle?.onWheel(e);
  };
  function isStepPointerBlocked(b: HTMLElement | null, e: PointerEvent): boolean {
    if (!b || e.button === 1 || !e.isPrimary) return true;
    return (
      ui.gesture === "Pan" && Boolean($(".dmTouch")?.offsetWidth) && Boolean(b.closest(".dmCells"))
    );
  }
  function interceptPointerDown(e: PointerEvent): boolean {
    if (drag || gestures.busy()) return false;
    return Boolean(circle?.onPointerDown(e) || gestures.onPointerDown(e));
  }
  function stepIndexAt(src: HTMLElement[], startIdx: number, x: number): number {
    let j = startIdx;
    while (j > 0 && Number(src[j].dataset.tick) > x) j--;
    while (j + 1 < src.length && Number(src[j + 1].dataset.tick) <= x) j++;
    return j;
  }
  panel.onpointerdown = (e: PointerEvent) => {
    if (interceptPointerDown(e)) return;
    const b = (e.target as HTMLElement | null)?.closest("[data-tick]") as HTMLElement | null;
    if (isStepPointerBlocked(b, e)) return;
    if (b?.classList.contains("dmLevel") && gestures.tryStartVelocityRamp(b, e)) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    start(b, e);
  };
  panel.onpointermove = (e: any) => {
    if (circle?.onPointerMove(e) || gestures.onPointerMove(e)) return;
    if (!drag || drag.id !== e.pointerId) return;
    const {
      rect,
      buttons,
      levels,
      last,
      index,
      y,
      stroke: { action, changed },
    } = drag;
    const src = buttons.length ? buttons : levels;
    if (action === "select") return;
    if (action === "modulate") {
      if (e.clientY !== y || changed) draw(index, e);
      return;
    }
    const x = clamp(((e.clientX - rect.left) / rect.width) * total, 0, total);
    const j = stepIndexAt(src, last, x);
    if (last === j) {
      if (action === "graph" && (e.clientY !== y || changed)) draw(j, e);
      return;
    }
    const dir = Math.sign(j - last);
    for (let k = last + dir; k !== j + dir; k += dir) draw(k, e);
  };
  panel.onpointerup = (e: any) => {
    if (circle?.onPointerUp(e) || gestures.onPointerUp(e)) return;
    if (drag?.id !== e.pointerId) return;
    panel.onpointermove(e);
    releaseCapture(e.pointerId);
    finish();
  };
  panel.onpointercancel = panel.onlostpointercapture = (e: any) => {
    if (circle?.cancel(e.pointerId) || gestures.cancel(e.pointerId)) return;
    if (drag?.id === e.pointerId) {
      drag = null;
      hideDragTag();
      refresh();
    }
  };
  let lastTime = -1;
  return {
    busy: () => Boolean(drag || gestures.busy() || circle?.busy() || ui.open),
    disconnect() {
      observer?.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    },
    frame(time: number, playing: boolean, absolute: any, pads: any) {
      const live = playing && drumNumber(g, Math.floor(time)) === drumNumber(g, bar);
      const now = live ? absolute * ticks(g) : -1;
      heads.forEach((head) => {
        const laneEl = head.closest("[data-lane]") as HTMLElement | null;
        const idx = laneEl ? Number(laneEl.dataset.lane) : -1;
        head.classList.toggle("lit", !!(playing && idx >= 0 && pads?.[idx]?.flash));
      });
      if (circleStage) {
        updateCircleFrame(circleStage, live, playing, absolute, pads);
        return;
      }
      if (now === lastTime) return;
      lastTime = now;
      lines.forEach((line, i) => {
        line.hidden = !live;
        const t = now % (rowSpan(g.drums[i], count(g)) * 6);
        if (live) line.style.left = (t / total) * 100 + "%";
      });
    },
  };
}
