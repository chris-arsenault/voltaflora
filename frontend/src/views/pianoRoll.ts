import type { Note, Session } from "../engine/model";
import { help } from "../components/hints";
import { resetSequence } from "./patternStrip";
import {
  applyStrum,
  drawSlide,
  drawTrill,
  drawVibrato,
  slidePitch,
  type TrillSpec,
  type VibratoSpec,
} from "../sequencing/slides";
import {
  findSlurTarget,
  formatTrillLabel,
  formatVibratoLabel,
  hasPitchContour,
  nextScalePitchOffset,
  noteContourSvg,
  slurArcsSvg,
  slurPreviewArcSvg,
} from "./pianoContours";
import {
  chordStrumLinesSvg,
  sculptNoteGate,
  sculptOverlaySvg,
  sculptTrillTarget,
  sculptVibratoCrest,
} from "./pianoSculpt";
import {
  applyDynDrag,
  dynLevelToY,
  dynYToLevel,
  dynamicsLaneSvg,
  formatDynSummary,
  phraseRampSvg,
  type DynDragContext,
} from "./pianoDynamics";
import {
  dynamicsPinsOf,
  noteVelocityAt,
  removeDynamicsPin,
  toggleShapedAccent,
} from "../sequencing/dynamics";
import {
  grids,
  q,
  qp,
  unit,
  identity,
  scales,
  scaleGroups,
  combineTies,
} from "../sequencing/music";
import {
  formatPitch,
  inScale,
  isMicrotonal,
  isMicrotonalScale,
  isTonic,
  rollRows,
  rowIndex,
} from "../sequencing/scales";
import { count, beat } from "../sequencing/rhythm";
import { clamp, roots } from "../engine/values";
import { VOICE_COUNTS, formatVoiceOption, maxSimultaneousNotes } from "../library/polyphony";

const pitch = (p: number) => formatPitch(p);
const black = (p: number) => Number.isInteger(p) && [1, 3, 6, 8, 10].includes(((p % 12) + 12) % 12);
const tools = ["Draw", "Select", "Slide", "Erase"];
const paths: Record<string, string> = {
  Pan: "M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4",
  Automation: "M3 18L10 7l5 7 6-10 M1 16h4v4H1z M8 5h4v4H8z M13 12h4v4h-4z",
  Drums: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  Settings: "M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z",
  Draw: "M4 15 16 3l5 5L9 20l-6 1zM13 6l5 5",
  Select: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M4 12h.2M12 4h.2M20 12h.2M12 20h.2",
  Slide: "M3 17h6l6-10h6M3 14v6M21 4v6",
  Erase: "m3 14 11-11 8 8-10 10H9zM7 10l8 8M12 21h10",
  Listen: "M3 10v5h4l5 4V5l-5 5zM16 9q3 3 0 6M19 6q6 6 0 12",
  Plus: "M5 12h14M12 5v14",
  Minus: "M5 12h14",
  Fit: "M4 5v14M20 5v14M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3",
  Fold: "M5 4h14M5 20h14M9 8l3 3 3-3M9 16l3-3 3 3",
  Piano: "M2 5h20v14H2zM7 5v8M5 5v8M6 13v6M12 5v14M17 5v8M19 5v8M18 13v6",
  Up: "m6 15 6-6 6 6",
  Down: "m6 9 6 6 6-6",
};
const icon = (k: any) =>
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[k] + '"/></svg>';
const button = (
  k: any,
  label: string,
  on: any = false,
  caption: any = "",
  disabled: any = false,
  details?: any
) =>
  "<button " +
  (details ? help(details) : "") +
  ' type="button" data-pr="' +
  k +
  '" title="' +
  label +
  '" aria-label="' +
  label +
  '" class="' +
  (on ? "on" : "") +
  '" ' +
  (disabled ? "disabled" : "") +
  ">" +
  icon(k) +
  caption +
  "</button>";
const control = (k: any, label: string, v: any, options: any) =>
  "<label>" +
  label +
  '<select aria-label="' +
  (label || k) +
  '" data-prfield="' +
  k +
  '">' +
  options
    .map((x: any) => "<option " + (x === v ? "selected" : "") + ">" + x + "</option>")
    .join("") +
  "</select></label>";
function scaleControl(v: string): string {
  const groups = scaleGroups
    .map(
      (g) =>
        '<optgroup label="' +
        g.label +
        '">' +
        Object.keys(g.scales)
          .map((x) => "<option " + (x === v ? "selected" : "") + ">" + x + "</option>")
          .join("") +
        "</optgroup>"
    )
    .join("");
  return '<label><select aria-label="Scale" data-prfield="Scale">' + groups + "</select></label>";
}
function scaleStateClass(keyMember: boolean, fold: boolean): string {
  if (keyMember) return "inKey";
  return fold ? "outKey" : "";
}
function keyButtonMarkup(p: number, root: number, scale: string, fold: boolean): string {
  const sharp = black(p);
  const tonic = isTonic(p, root);
  const state = scaleStateClass(inScale(p, root, scale), fold);
  const micro = isMicrotonal(p);
  const label = pitch(p);
  return (
    '<button tabindex="-1" title="Play ' +
    label +
    '" aria-label="Play ' +
    label +
    '" data-pitch="' +
    p +
    '" class="' +
    (sharp ? "sharp" : "natural") +
    (tonic ? " tonic" : "") +
    (state ? " " + state : "") +
    (micro ? " micro" : "") +
    '">' +
    label +
    "</button>"
  );
}
function rowMarkup(
  p: number,
  root: number,
  scale: string,
  fold: boolean,
  scaleMode: boolean
): string {
  const tonic = isTonic(p, root);
  const state = scaleStateClass(inScale(p, root, scale), fold);
  const octave = scaleMode ? tonic : Number.isInteger(p) && p % 12 === 0;
  return (
    '<div data-row="' +
    p +
    '" class="' +
    (black(p) ? "sharp " : "") +
    (state ? state + " " : "") +
    (tonic ? "root " : "") +
    (isMicrotonal(p) ? "micro " : "") +
    (octave ? "octave" : "") +
    '"></div>'
  );
}
const menu = (cmd: any, label = cmd, shortcut = "") =>
  '<button data-cmd="' + cmd + '">' + label + "<kbd>" + shortcut + "</kbd></button>";
const attrs: Record<string, string | null> = {
  Velocity: null,
  Pressure: "pressure",
  "End pressure": "pressureEnd",
  Timbre: "timbre",
  "End timbre": "timbreEnd",
  Bend: "bend",
  Gate: "gate",
  Strength: "strength",
};
const gridKeys = Object.keys(grids).sort((a, b) => grids[b] - grids[a]);
const view: Record<string, any> = {
  tool: "Draw",
  preview: true,
  zoom: 1,
  span: null,
  center: null,
  left: 0,
  fold: false,
  root: null,
  scale: null,
  attr: "Velocity",
  length: "Grid",
};
let active: any;
export function leaveRoll() {
  active?.disconnect();
  active = null;
}
export function resetRoll(resetKey = false) {
  Object.assign(view, {
    center: null,
    centerOffset: 0,
    focusAnchor: null,
    span: null,
    left: 0,
    zoom: 1,
  });
  view.anchor = null;
  if (resetKey) resetSequence();
  if (resetKey)
    Object.assign(view, { scale: null, root: null, fold: false, pan: false, tool: "Draw" });
}
export const rollBusy = () => active?.busy();
export function rollFrame(pos: any, playing: boolean, voices: any) {
  active?.frame(pos, playing, voices);
}
export function rollKeys(event: any) {
  return active?.key(event);
}
export function laneAmount(n: any, attr: any) {
  const m = n[4];
  if (attr === "Velocity") return n[3];
  if (attr === "Bend") return ((m.bend || 0) + 1) / 2;
  const v =
    m[attrs[attr]!] ??
    (
      {
        "End pressure": m.pressure,
        "End timbre": m.timbre,
        Gate: m.staccato ? 0.45 : Math.max(0.8, 1 - 0.09 / n[2]),
        Strength: 1,
      } as Record<string, number>
    )[attr] ??
    0;
  return clamp(v);
}
export function applyLane(n: any, attr: any, amount: number) {
  const v = clamp(amount);
  if (attr === "Velocity") n[3] = Math.max(1, Math.round(v * 127)) / 127;
  else n[4][attrs[attr]!] = attr === "Bend" ? 2 * v - 1 : v;
}
// Deltas are always relative to the original mouse-down values, including
// when a drag reverses after hitting the MIDI ceiling or floor.
export function dragVelocity(notes: any, initial: any, dy: any) {
  notes.forEach((n: any, i: any) => applyLane(n, "Velocity", initial[i] - dy / 127));
}
export function rollPitches(root: any, scale: any, fold: any, notes: any) {
  return rollRows(root ?? 0, scale ?? "Minor", !!fold, notes ?? []);
}
function shiftOctave(
  group: Note[],
  dx: number,
  semitones: number,
  total: number,
  start: number
): void {
  if (!group.length) return;
  const lo = Math.min(...group.map((n) => n[1]));
  const hi = Math.max(...group.map((n) => n[1]));
  const dp = clamp(semitones, -lo, 127 - hi);
  const dt = clamp(
    dx,
    start - Math.min(...group.map((n) => n[0])),
    Math.max(0, total - Math.max(...group.map((n) => n[0] + n[2])))
  );
  for (const n of group) {
    n[0] = q(n[0] + dt);
    n[1] = qp(n[1] + dp);
  }
}
function arrowShift(
  group: Note[],
  dx: number,
  dy: number,
  shiftKey: boolean,
  end: number,
  rows: number[],
  grid: number,
  start: number
): void {
  if (shiftKey && dy) {
    shiftOctave(group, dx, -dy * 12, end, start);
    return;
  }
  const edge = dx && shiftKey ? "right" : "";
  shiftNotes(group, dx, dy, edge, end, rows, grid, start);
}
export function shiftNotes(
  group: any,
  dx: any,
  dy: any,
  edge: any,
  total: number,
  rows: any,
  min: number,
  start = 0
) {
  if (!group.length) return;
  if (edge) {
    const maxCut = Math.min(...group.map((n: any) => Math.max(0, n[2] - min)));
    const shift =
      edge === "left"
        ? clamp(dx, start - Math.min(...group.map((n: any) => n[0])), maxCut)
        : clamp(dx, -maxCut, Math.max(0, total - Math.max(...group.map((n: any) => n[0] + n[2]))));
    for (const n of group) {
      if (edge === "left") n[0] = q(n[0] + shift);
      n[2] = q(n[2] + (edge === "left" ? -shift : shift));
    }
  } else {
    const indexes = group.map((n: any) => rowIndex(rows, n[1]));
    const y = clamp(dy, -Math.min(...indexes), rows.length - 1 - Math.max(...indexes));
    const x = clamp(
      dx,
      start - Math.min(...group.map((n: any) => n[0])),
      Math.max(0, total - Math.max(...group.map((n: any) => n[0] + n[2])))
    );
    group.forEach((n: any, i: any) => {
      n[0] = q(n[0] + x);
      n[1] = rows[indexes[i] + y];
    });
  }
}
const voiceSelect = (k: string, label: string, value: number, options: number[]) =>
  `<label>${label}<select data-k="${k}" aria-label="${label || k}">${options
    .map(
      (id) =>
        `<option value="${id}" ${String(value) === String(id) ? "selected" : ""}>${id}</option>`
    )
    .join("")}</select></label>`;
function articulations(sel: Note[]) {
  const m = sel[0]?.[4] || {};
  return (
    '<div class="prMarks">' +
    ["Slur", "Tie", "Accent", "Staccato", "Vibrato", "Trill"]
      .map(
        (k) =>
          `<button data-cmd="art:${k}" aria-pressed="${!!m[k.toLowerCase()]}" ${sel.length ? "" : "disabled"}>${k}</button>`
      )
      .join("") +
    "</div>"
  );
}
const toolShortcuts: Record<string, Array<[string, string]>> = {
  Draw: [
    ["Click / drag", "Add, move or resize notes"],
    ["Drag right edge vertically", "Draw a pitch slide"],
    ["Top edge glyphs (tr · ~ · ⌒)", "Click or drag Trill, Vibrato, and Slur right on the note"],
    ["Drag wave pins (◆ / ○ / □)", "Adjust onset, depth/pitch & rate/speed"],
    ["Bottom gate tick · top-right dot", "Trim Gate/Staccato · Pull Slur arc"],
    ["Hover chord & drag dashed line", "Strum chord (notes stay grid-aligned)"],
    ["Velocity bar: edges / top / sweep", "Shape crescendo, decrescendo, swell & phrase ramp"],
    ["Double-click note · Right-click pin", "Toggle shaped Accent · Clear that effect"],
  ],
  Select: [
    ["Drag", "Select notes in a box"],
    ["Ctrl/⌘ + click", "Toggle a note"],
    ["Shift + click", "Erase a note"],
    ["Arrow keys", "Move selected notes"],
  ],
  Slide: [
    ["Drag from note", "Draw a pitch slide"],
    ["Click note", "Clear its slide"],
  ],
  Erase: [
    ["Click or drag", "Remove notes"],
    ["Ctrl/⌘ + Z", "Undo the last edit"],
  ],
};
const toolShortcutKeys = ["D", "S", "G", "E"];
export function rollMarkup({ g, config, snap, sel, mode, voice, visible }: any) {
  view.root = clamp(Math.round(config.root) || 0, 0, 11);
  view.scale = Object.hasOwn(scales, config.scale) ? config.scale : "Minor";
  const entries = tools
    .map((t, i) =>
      button(t, t + " (" + toolShortcutKeys[i] + ")", view.tool === t, "", false, {
        title: t,
        key: toolShortcutKeys[i],
        gestures: toolShortcuts[t],
      })
    )
    .join("");
  const any = sel.length > 0;
  return `<div class="piano">
 <div class="prTools">
  <div class="prGroup">${entries}<button class="panTool ${view.pan ? "on" : ""}" data-pr="Pan" aria-pressed="${!!view.pan}" aria-label="Pan piano roll">${icon("Pan")}Pan</button></div>
  <div class="prGroup">${control("Snap", "Snap", snap, gridKeys)}${control("Length", "Length", view.length, ["Grid", ...gridKeys])}</div>
  <div class="prGroup">${control("Root", "Key", roots[view.root], roots)}${scaleControl(view.scale)}${button("Fold", "Fold to scale and used pitches", view.fold)}</div>
  <div class="grow"></div>
  ${button("Listen", "Preview notes while editing", view.preview)}
  <div class="prGroup">${button("Minus", "Zoom out", false, "", view.zoom <= 1)}${button("Fit", "Fit phrase")}${button("Plus", "Zoom in", false, "", view.zoom >= 128)}</div>
  <details><summary>Edit ${icon("Down")}</summary><div class="prMenu">
   ${menu("All", "Select all", "Ctrl A")}${menu("Copy", "Copy", "Ctrl C")}${menu("Paste", "Paste", "Ctrl V")}${menu("Duplicate", "Duplicate", "Ctrl D")}${menu("Quantize", "Quantize", "Q")}${menu("−1", "Down a semitone", "↓")}${menu("+1", "Up a semitone", "↑")}${menu("Delete", "Delete", "Del")}
   ${voiceSelect("voice", "Voice", voice, [1, 2, 3, 4])}
  </div></details>
 </div>
 <div class="prEditor">
   <div class="prCorner">${button("Up", "Up an octave") + button("Down", "Down an octave")}</div>
   <div class="prRuler"><div></div></div>
   <div class="prKeys"><div></div></div>
   <div class="prScroll"><div class="prSheet"><div class="prRows"></div><div class="prLines"></div><div class="prNotes"></div><div class="prArcLayer"></div><div class="prStrumLayer" hidden></div><div class="prHandles"></div><div class="prGhost" hidden></div><div class="prBox" hidden></div></div></div>
   <div class="prLaneLabel">${control("Expression", "", view.attr, Object.keys(attrs))}<output></output></div>
   <div class="prLane"><div><div class="prLines"></div><div class="prStems"></div><div class="prDynRamp" hidden></div><div class="prDynBead" hidden></div></div></div>
   <div class="prHead" hidden></div>
 </div>
 <div class="prStatus">${articulations(sel)}<span class="prInfo"></span><div class="grow"></div>
 ${mode ? "<span>Scratchpad active</span>" : !g.clip ? "<span>Generator active</span>" : ""}
 ${any ? "<strong>" + sel.length + " selected</strong>" + '<button data-pr="details" aria-expanded="false" title="Note details" aria-label="Note details">' + icon("Settings") + "</button>" : "<span>" + visible.length + " notes</span>"}
 </div>
 <input id="mid" type="file" hidden accept=".mid,.midi">
 </div>`;
}
export function pianoVoicesControl(voices: number, unison: number, maxChord: number): string {
  const clamped = maxChord > voices;
  const title = clamped
    ? `Sequence has ${maxChord}-note chords; increase Voices to hear all notes together`
    : "Instrument polyphony (Voices)";
  const opts = VOICE_COUNTS.map(
    (n) => `<option value="${n}" ${n === voices ? "selected" : ""}>${formatVoiceOption(n)}</option>`
  ).join("");
  const uni = unison > 1 ? `<span class="prUnison" title="Unison copies">×${unison}</span>` : "";
  return `<div class="prVoices${clamped ? " warn" : ""}" title="${title}"><select aria-label="Polyphony" data-k="polyphony">${opts}</select>${uni}<button type="button" data-do="voice" title="Voice settings (unison, glide, steal)" aria-label="Voice settings">${icon("Settings")}</button></div>`;
}
export function pianoNav(g: Session, source: any, page = "Roll", inst?: Session) {
  const polyphony =
    page === "Roll" && inst
      ? pianoVoicesControl(
          inst.settings.voices,
          inst.settings.unison,
          maxSimultaneousNotes(inst.notes[0])
        )
      : "";
  return `<div class="prNav">
 <div class="prTabs">${["Roll", "Drums", "Automation"].map((k) => '<button data-cmd="page:' + k + '" class="' + (k === page ? "current" : "") + '">' + (k === "Roll" ? icon("Piano") + "Piano roll" : icon(k) + k) + "</button>").join("")}</div>
 <div class="grow"></div>
 ${polyphony}
 <div class="prBars"><select aria-label="Bars" data-k="bars">${Array.from({ length: 16 }, (_, i) => '<option value="' + (i + 1) + '" ' + (i + 1 === g.bars ? "selected" : "") + ">" + (i + 1) + (i ? " bars" : " bar") + "</option>").join("")}</select></div>
 ${source}${page === "Roll" ? `<details><summary>MIDI ${icon("Down")}</summary><div class="prMenu">${menu("Import MIDI")}${menu("Export MIDI")}</div></details>` : ""}
 </div>`;
}

const toolKeys: Record<string, string> = {
  d: "Draw",
  s: "Select",
  g: "Slide",
  e: "Erase",
};
const CLICK_TOGGLE_KINDS = new Set(["slide", "slur-dot", "trill-start", "vib-start"]);
const WAVE_SCULPT_KINDS = new Set([
  "vib-onset",
  "vib-crest",
  "trill-onset",
  "trill-target",
  "gate-tick",
]);
const DYN_GESTURE_KINDS = new Set([
  "dyn-start",
  "dyn-end",
  "dyn-pin",
  "dyn-rim",
  "dyn-ramp-note",
  "dyn-body",
  "dyn-phrase",
]);
const SCULPT_FIELD: Record<string, string> = {
  "vib-onset": "vibrato",
  "vib-crest": "vibrato",
  "vib-start": "vibrato",
  "trill-onset": "trill",
  "trill-target": "trill",
  "trill-start": "trill",
  slide: "slides",
};
function isTopRim(el: HTMLElement | null, e: PointerEvent, rowH: number): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 18) return false;
  const edgePad = Math.min(7, r.width * 0.2);
  if (e.clientX - r.left < edgePad || r.right - e.clientX < edgePad) return false;
  const band = clamp(rowH * 0.34, 4, 7);
  return e.clientY - r.top <= band;
}
function isTrimmedGate(m: Record<string, unknown>): boolean {
  return Boolean(m.staccato || (typeof m.gate === "number" && m.gate < 0.92));
}
function noteGateCss(m: Record<string, unknown>): string {
  if (typeof m.gate === "number" && m.gate < 0.92) {
    return `;--gate:${Math.round(clamp(m.gate, 0.15, 1) * 100)}%`;
  }
  return m.staccato ? ";--gate:45%" : "";
}
function noteCursor(tool: string, onRim: boolean, altKey: boolean, edgeHit: string): string {
  if (tool === "Erase") return "not-allowed";
  if (onRim) return "ns-resize";
  if (tool === "Slide" || altKey) return "crosshair";
  return edgeHit ? "ew-resize" : "grab";
}
function pickNoteKind(
  tool: string,
  hasStem: boolean,
  rightButton: boolean,
  altKey: boolean,
  onSlideDot: boolean,
  onTopRim: boolean
): string {
  if (hasStem) return "lane";
  if (onTopRim && tool === "Draw") return rightButton ? "trill" : "vibrato";
  if (rightButton) return "velocity";
  if (altKey) return "vibrato";
  if (onSlideDot || tool === "Slide") return "slide";
  return "existing";
}
function preserveExistingWaveOnRim(d: Record<string, unknown>, n: Note): void {
  const vib = n[4]?.vibrato as VibratoSpec | undefined;
  if (d.kind === "vibrato" && vib) {
    d.kind = "vib-crest";
    d.initRate = vib[1];
    d.initStartU = vib[2];
    d.startU = vib[2];
    return;
  }
  const tri = n[4]?.trill as TrillSpec | undefined;
  if (d.kind === "trill" && tri) {
    d.kind = "trill-target";
    d.initSteps = tri[1];
    d.initStartU = tri[2];
    d.startU = tri[2];
  }
}
function initialSculptStartU(
  kind: string,
  vib: VibratoSpec | undefined,
  tri: TrillSpec | undefined
): number {
  if (kind.startsWith("vib")) return vib ? vib[2] : 0;
  return tri ? tri[2] : 0;
}
function clearNoteEffect(note: Note, kind: string): boolean {
  const m = note[4];
  if (!m) return false;
  const field = SCULPT_FIELD[kind];
  if (field) return toggleOptionalField(m, field, undefined);
  if (kind === "slur-dot" && m.slur) {
    m.slur = false;
    delete m.to;
    return true;
  }
  if (kind === "gate-tick" && (m.staccato || typeof m.gate === "number")) {
    delete m.gate;
    m.staccato = false;
    return true;
  }
  return false;
}
function applySlurLink(source: Note, target: Note): void {
  const m = (source[4] ??= {});
  m.slur = true;
  m.tie = false;
  m.staccato = false;
  m.to = target[4]?.id;
  source[2] = q(target[0] - source[0]);
}
function toggleSlurClick(note: Note, list: Note[]): boolean {
  const m = (note[4] ??= {});
  if (m.slur) {
    m.slur = false;
    delete m.to;
    return true;
  }
  const next = list.find(
    (b) => b !== note && b[0] > note[0] && (b[4]?.voice || 1) === (m.voice || 1)
  );
  if (!next) return false;
  applySlurLink(note, next);
  return true;
}
function toggleOptionalField(m: Record<string, unknown>, key: string, fallback: unknown): boolean {
  if (m[key]) {
    delete m[key];
    return true;
  }
  if (fallback === undefined) return false;
  m[key] = fallback;
  return true;
}
function toggleDefaultContourOnClick(
  d: Record<string, unknown>,
  list: Note[],
  rows: number[]
): boolean {
  const note = d.note as Note;
  const m = (note[4] ??= {});
  if (d.kind === "slide") return toggleOptionalField(m, "slides", undefined);
  if (d.kind === "vib-start") return toggleOptionalField(m, "vibrato", [0.5, 5.5, 0]);
  if (d.kind === "trill-start") {
    return toggleOptionalField(m, "trill", [nextScalePitchOffset(rows, note[1], -1), 6, 0]);
  }
  return d.kind === "slur-dot" ? toggleSlurClick(note, list) : false;
}
function notePitchBounds(notes: Note[]): [number, number] {
  let min = notes.length ? 127 : 48;
  let max = notes.length ? 0 : 72;
  for (const n of notes) {
    min = Math.min(min, n[1]);
    max = Math.max(max, n[1]);
    const m = n[4];
    for (const [, y] of (m?.slides as Array<[number, number]>) || []) {
      const p = clamp(n[1] + y, 0, 127);
      min = Math.min(min, p);
      max = Math.max(max, p);
    }
    if (m?.trill) {
      const tp = clamp(n[1] + (m.trill as TrillSpec)[0], 0, 127);
      min = Math.min(min, tp);
      max = Math.max(max, tp);
    }
    if (m?.vibrato) {
      const dp = (m.vibrato as VibratoSpec)[0];
      min = Math.min(min, clamp(n[1] - dp, 0, 127));
      max = Math.max(max, clamp(n[1] + dp, 0, 127));
    }
  }
  return [min, max];
}
function noteAriaTitle(n: Note, posText: string): string {
  const [, p, , v, m = {}] = n;
  let title = pitch(p) + " · " + posText + " · velocity " + Math.round(v * 127);
  if (m.slides) title += " · slide to " + pitch(qp(slidePitch(p, m.slides, 1)));
  if (m.vibrato) title += " · " + formatVibratoLabel(m.vibrato as VibratoSpec);
  if (m.trill) title += " · " + formatTrillLabel(m.trill as TrillSpec);
  return title;
}

// Transient edits stay local until pointer-up, giving a whole gesture one undo step.
export function mountRoll(api: any, state: any) {
  const { g, root, redraw, preview } = api;
  const { notes, sel, edit, choose, pick, voice, snap, current, setCursor, setSnap, start, end } =
    state;
  const controller = new AbortController(),
    options = { signal: controller.signal };
  const $ = (q: any) => root.querySelector(q),
    all = (q: any) => root.querySelectorAll(q);
  const panel = $(".piano"),
    scroll = $(".prScroll"),
    sheet = $(".prSheet"),
    keys = $(".prKeys>div"),
    head = $(".prHead");
  const ruler = $(".prRuler>div"),
    lane = $(".prLane>div"),
    ghost = $(".prGhost"),
    box = $(".prBox"),
    info = $(".prInfo");
  const ensureLayer = (cls: string, hide = false): HTMLElement => {
    let el = sheet.querySelector("." + cls) as HTMLElement | null;
    if (!el) {
      el = document.createElement("div");
      el.className = cls;
      el.hidden = hide;
      sheet.insertBefore(el, ghost);
    }
    return el;
  };
  const arcLayer = ensureLayer("prArcLayer", false);
  const strumLayer = ensureLayer("prStrumLayer", true);
  const handleLayer = ensureLayer("prHandles", false);
  const topBead = ensureLayer("prTopBead", true);
  const ensureLaneEl = (cls: string): HTMLElement => {
    let el = lane.querySelector("." + cls) as HTMLElement | null;
    if (!el) {
      el = document.createElement("div");
      el.className = cls;
      el.hidden = true;
      lane.append(el);
    }
    return el;
  };
  const dynRampLayer = ensureLaneEl("prDynRamp");
  const dynBead = ensureLaneEl("prDynBead");
  const details = $(".noteDetails");
  function toggleDetails(open: any) {
    if (!details) return;
    details.hidden = !open;
    $('[data-pr="details"]').setAttribute("aria-expanded", String(open));
  }
  const rows = rollPitches(view.root, view.scale, view.fold, notes);
  const total = end - start,
    bar = count(g),
    unitBeat = beat(g),
    grid = grids[snap];
  const duration = grids[view.length] || grid;
  const inputVoice = voice;
  const selected = new Set<string>(sel.map((n: any) => n[4].id));
  const snapTime = (x: number) => q(Math.round(x / grid) * grid);
  const cell = (x: number) => {
    const off = Math.floor(x / bar) * bar;
    return q(off + Math.floor((x - off + 0.000001) / grid) * grid);
  };
  const nearest = (x: number) => {
    const off = Math.floor(x / bar) * bar;
    return Math.min(off + bar, off + snapTime(x - off));
  };
  const colors = ["#8eebbb", "#ffbc8b", "#90cafa", "#c5a9ff"];
  let H: any,
    step: any,
    gesture: any,
    lastAudition: any,
    lastPlay: any,
    playNotes: any[] = [],
    hotKey: any,
    hover: any,
    observer;
  const busy = () => gesture || !!$("details[open]") || (details && !details.hidden);
  const position = (t: number) =>
    [
      1 + Math.floor(t / bar),
      1 + Math.floor((t % bar) / unitBeat),
      1 + Math.round((t % unitBeat) / grid),
    ].join(".");
  const label = (p: any) => pitch(p);
  const timeX = (t: any) => (t - start) * step;
  const clearHint = () => {
    info.textContent = sel.length ? "" : view.tool;
  };
  const attrText = (n: any) =>
    view.attr === "Velocity"
      ? Math.round(n[3] * 127)
      : view.attr === "Bend"
        ? (laneAmount(n, view.attr) * 2 - 1).toFixed(2)
        : Math.round(laneAmount(n, view.attr) * 100) + "%";
  const display = (n: any) => {
    info.textContent =
      label(n[1]) +
      "   ·   " +
      position(n[0]) +
      "   ·   " +
      Math.round(n[2] * unit) +
      " ticks   ·   " +
      view.attr +
      " " +
      attrText(n);
  };
  const audition = (p: any, v = 0.78, force = false) => {
    if (lastAudition === p || (!force && !view.preview)) return;
    lastAudition = p;
    preview(p, v, force);
  };
  const showKey = (p: any) => {
    hotKey?.classList.remove("prHot");
    hover?.classList.remove("prHot");
    hotKey = keys.querySelector('[data-pitch="' + p + '"]');
    hover = $('.prRows [data-row="' + p + '"]');
    hotKey?.classList.add("prHot");
    hover?.classList.add("prHot");
  };
  function geometry(el: any, x: any, y: any, w: any, h: any) {
    Object.assign(el.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
  }
  function anchorAt(p: number | undefined) {
    if (p != null && H)
      view.focusAnchor = { pitch: p, offset: rowIndex(rows, p) * H - scroll.scrollTop };
  }
  function anchorSurviving(p: number) {
    if (!H) return;
    const keep = rows.find((r) => inScale(r, view.root, view.scale) && r >= p) ?? rows[0];
    anchorAt(keep);
  }
  function syncScroll() {
    const x = scroll.scrollLeft,
      y = scroll.scrollTop;
    keys.style.transform = "translateY(" + -y + "px)";
    ruler.style.transform = lane.style.transform = "translateX(" + -x + "px)";
    view.left = x / step;
    const midRow = clamp((y + scroll.clientHeight / 2) / H - 0.5, 0, Math.max(0, rows.length - 1));
    const idx = Math.round(midRow);
    view.anchor = { top: y, H, rows: rows.join() };
    view.center = rows[idx];
    view.centerOffset = midRow - idx;
    if (!gesture) {
      ghost.hidden = true;
      topBead.hidden = true;
      dynBead.hidden = true;
      showKey(null);
    }
    if (lastPlay != null) playhead(lastPlay);
  }
  function playhead(pos: any) {
    const x = pos * total * step - scroll.scrollLeft;
    head.hidden = pos < 0 || pos >= 1 || x < 0 || x > scroll.clientWidth;
    head.style.transform = "translateX(" + x + "px)";
  }
  function frame(pos: any, playing: boolean, voices: any = []) {
    const transport = pos * g.bars;
    pos = (transport * bar - start) / total;
    if (playing && lastPlay != null && view.left > 0 && pos < lastPlay - 0.5 && !gesture)
      scroll.scrollLeft = 0;
    if (
      playing &&
      lastPlay !== pos &&
      !gesture &&
      lastPlay !== null &&
      lastPlay * total * step - scroll.scrollLeft <= scroll.clientWidth &&
      pos * total * step - scroll.scrollLeft > scroll.clientWidth
    )
      scroll.scrollLeft = pos * total * step;
    lastPlay = pos;
    playhead(pos);
    head.classList.toggle("running", playing);
    const activePitches: number[] = [],
      held = new Set();
    for (const v of voices)
      if (playing && v.gate) {
        activePitches.push(v.pitch);
        held.add(v.id);
      }
    for (const { el, n, voiceId } of playNotes) {
      const time = pos * total + start,
        hit = playing && n[0] <= time && n[0] + n[2] > time;
      el.classList.toggle("underPlayhead", hit);
      el.classList.toggle("sounding", hit && held.has(voiceId));
    }
    const activeKeys = new Set(activePitches.map((p) => rows[rowIndex(rows, p)]));
    for (const key of keys.children)
      key.classList.toggle("sounding", activeKeys.has(+key.dataset.pitch));
  }
  function drawNotes(list: any, ids: any) {
    let blocks = "",
      stems = "";
    const stacks = new Map();
    for (const n of list) stacks.set(n[0], (stacks.get(n[0]) || 0) + 1);
    const at = new Map();
    for (let i = 0; i < list.length; i++) {
      const n = list[i],
        [t, p, d, v, m] = n,
        x = timeX(t);
      const sel = ids.has(m.id),
        col = sel ? "#ffd186" : colors[(m.voice || 1) - 1] || colors[0];
      const top = rowIndex(rows, p) * H,
        w = Math.max(4, Math.min(end - t, d) * step - 2);
      const bent = hasPitchContour(m);
      const tag =
        (m.accent ? "› " : "") +
        pitch(p) +
        (m.staccato ? " •" : "") +
        (m.slur ? " ⌒" : m.tie ? " ~" : "");
      const title = noteAriaTitle(n, position(t));
      blocks +=
        '<div data-midi="' +
        i +
        '" role="button" aria-label="' +
        title +
        '" aria-pressed="' +
        sel +
        '" class="prNote' +
        (bent ? " bent" : "") +
        (m.accent ? " accent" : "") +
        (m.staccato ? " staccato" : "") +
        (isTrimmedGate(m) ? " trimmed" : "") +
        (sel ? " picked" : "") +
        '" style="top:' +
        (top + 1) +
        "px;left:" +
        (x + 1) +
        "px;width:" +
        w +
        "px;--tone:" +
        col +
        ";--level:" +
        v +
        noteGateCss(m) +
        '">' +
        (bent ? noteContourSvg(n, w, H, step, g.bpm, rows) : w > 27 ? tag : "") +
        "</div>";
      const offset = at.get(t) || 0;
      at.set(t, offset + 1);
      const xx = Math.min(
        total * step - 5,
        x + 6 + offset * Math.max(3, Math.min(11, (grid * step - 6) / stacks.get(t)))
      );
      const y = laneAmount(n, view.attr) * 100;
      const zero = view.attr === "Bend" ? 50 : 0;
      stems +=
        '<div class="prStem" data-stem="' +
        i +
        '" aria-label="' +
        label(p) +
        " " +
        view.attr +
        " " +
        attrText(n) +
        '" style="left:' +
        xx +
        "px;--tone:" +
        col +
        ";--amount:" +
        y +
        "%;--base:" +
        Math.min(zero, y) +
        "%;--distance:" +
        Math.abs(y - zero) +
        '%"><i></i></div>';
    }
    $(".prNotes").innerHTML = blocks;
    const sheetW = Math.round(total * step);
    const sheetH = rows.length * H;
    arcLayer.innerHTML = slurArcsSvg(list, rows, H, step, start, sheetW, sheetH);
    const isStrum = gesture?.kind === "strum";
    const keepOverlay = Boolean(gesture && (isStrum || WAVE_SCULPT_KINDS.has(gesture.kind)));
    handleLayer.hidden = Boolean(gesture && !keepOverlay);
    if (isStrum) {
      handleLayer.innerHTML = chordStrumLinesSvg(list, ids, rows, H, step, start, sheetW, sheetH);
    } else if (gesture && !keepOverlay) {
      handleLayer.innerHTML = "";
    } else {
      handleLayer.innerHTML = sculptOverlaySvg(
        list,
        ids,
        rows,
        H,
        step,
        start,
        end,
        sheetW,
        sheetH
      );
    }
    if (view.attr === "Velocity") {
      const stemsEl = $(".prStems") as HTMLElement;
      const laneH = Math.max(44, stemsEl.clientHeight || lane.clientHeight || 82);
      lane.classList.add("shapedVel");
      stemsEl.innerHTML = dynamicsLaneSvg(list, ids, colors, start, end, step, sheetW, laneH);
    } else {
      lane.classList.remove("shapedVel");
      $(".prStems").innerHTML = stems;
    }
    const origins = new Map();
    combineTies(g.notes[0], origins);
    playNotes = Array.from(all("[data-midi]"), (el) => {
      const n = list[+(el as HTMLElement).dataset.midi!],
        id = n[4].id;
      return { el, n, voiceId: origins.get(id) ?? id };
    });
  }
  function layout() {
    scroll.style.overflowX = view.zoom === 1 ? "hidden" : "auto";
    const span = scroll.clientWidth,
      height = scroll.clientHeight;
    if (!span || !height) return;
    const left = view.left,
      anchor = view.anchor;
    const [min, max] = notePitchBounds(notes);
    const center = view.center ?? (min + max) / 2;
    const inRange = rows.filter((p) => p >= min - 1e-4 && p <= max + 1e-4).length;
    view.span ??= Math.max(view.fold ? 14 : 20, inRange + 3);
    const minRowH = globalThis.matchMedia?.("(pointer:coarse), (max-width:740px)").matches
      ? 23
      : 13;
    const fillRowH = Math.min(34, Math.ceil(height / Math.max(1, rows.length)));
    H = Math.max(clamp(Math.floor(height / view.span), minRowH, 27), fillRowH);
    const limit = Math.min(
      128,
      Math.max(8, 2 ** Math.ceil(Math.log2((total * 24) / (grid * span))))
    );
    view.zoom = Math.min(view.zoom, limit);
    $('[data-pr="Plus"]').disabled = view.zoom >= limit;
    const w = Math.round(span * view.zoom);
    step = w / total;
    sheet.style.width = ruler.style.width = lane.style.width = w + "px";
    const scaleMode = !!view.fold || isMicrotonalScale(view.scale) || rows.length !== 128;
    panel.classList.toggle("scaleMode", scaleMode);
    sheet.style.height = keys.style.height = rows.length * H + "px";
    panel.style.setProperty("--prH", H + "px");
    const keyLayout = [view.root, view.scale, view.fold, scaleMode, ...rows].join();
    if (keys.dataset.layout !== keyLayout) {
      keys.dataset.layout = keyLayout;
      keys.innerHTML = rows
        .map((p) => keyButtonMarkup(p, view.root, view.scale, !!view.fold))
        .join("");
      $(".prRows").innerHTML = rows
        .map((p) => rowMarkup(p, view.root, view.scale, !!view.fold, scaleMode))
        .join("");
    }
    let times = "",
      lines = "";
    for (let origin = start; origin < end; origin += bar) {
      if (grid * step >= 5)
        for (let i = 0; i * grid < bar - 1e-6; i++)
          lines += '<i style="left:' + timeX(origin + i * grid) + 'px"></i>';
      for (let i = 0; i < g.meter[0]; i++) {
        const x = timeX(origin + i * unitBeat);
        const style = "left:" + x + "px;width:" + unitBeat * step + "px";
        lines +=
          '<i class="' +
          (i ? "beat" : "down") +
          (i % 2 ? " alt" : "") +
          '" style="' +
          style +
          '"></i>';
        const compact = unitBeat * step < 40;
        if (compact && i) continue;
        const label = i ? 1 + i : 1 + Math.round(origin / bar) + (compact ? "" : ".1");
        const width = compact ? bar * step : unitBeat * step;
        times +=
          '<span class="' +
          (i ? "" : "down") +
          '" style="left:' +
          x +
          "px;width:" +
          width +
          'px">' +
          label +
          "</span>";
      }
    }
    ruler.innerHTML = times + '<i class="prCaret" style="left:' + timeX(current) + 'px"></i>';
    for (const el of all(".prLines")) el.innerHTML = lines;
    lane.classList.toggle("bipolar", view.attr === "Bend");
    drawNotes(notes, selected);
    const focus = view.focusAnchor;
    view.focusAnchor = null;
    const same = anchor && anchor.H === H && anchor.rows === rows.join();
    if (focus) scroll.scrollTop = rowIndex(rows, focus.pitch) * H - focus.offset;
    else if (!same) {
      const offset = view.center != null ? (view.centerOffset ?? 0) : 0;
      scroll.scrollTop = (rowIndex(rows, center) + 0.5 + offset) * H - height / 2;
    } else if (scroll.scrollTop !== anchor.top) scroll.scrollTop = anchor.top;
    scroll.scrollLeft = left * step;
    syncScroll();
  }
  function point(e: any) {
    const r = sheet.getBoundingClientRect();
    const x = clamp(e.clientX - r.left, 0, total * step - 0.01),
      y = clamp(e.clientY - r.top, 0, sheet.offsetHeight - 0.01);
    const row = Math.floor(y / H);
    return { x, y, row, p: rows[row], t: cell(start + x / step) };
  }
  function edge(el: any, e: any) {
    const r = el.getBoundingClientRect(),
      limit = e.pointerType === "touch" ? Math.min(13, r.width * 0.3) : Math.min(8, r.width * 0.23);
    return r.right - e.clientX < limit ? "right" : e.clientX - r.left < limit ? "left" : "";
  }
  function applySlurGesture(d: Record<string, unknown>, pos: { x: number; y: number }): void {
    if (!d.dragged) return;
    const src = d.note as Note;
    const x1 = (src[0] + Math.min(src[2] * 0.5, 0.5) - start) * step;
    const y1 = rowIndex(rows, src[1]) * H + 2;
    const target = findSlurTarget(d.list as Note[], src, pos.x, pos.y, rows, H, start, step);
    d.slurTarget = target;
    const x2 = target ? (target[0] + Math.min(target[2] * 0.35, 0.5) - start) * step : pos.x;
    const y2 = target ? rowIndex(rows, target[1]) * H + 2 : pos.y;
    strumLayer.hidden = false;
    strumLayer.innerHTML = slurPreviewArcSvg(
      x1,
      y1,
      x2,
      y2,
      Boolean(target),
      Math.round(total * step),
      rows.length * H
    );
    info.textContent = target
      ? "Slur " + pitch(src[1]) + " ⌒ " + pitch(target[1])
      : "Drag onto a later note to slur";
  }
  function applyStrumGesture(d: Record<string, any>, dx: number, dy: number): void {
    const indices: number[] = d.strumIndices || [];
    if (indices.length < 2) return;
    const group = indices.map((idx) => d.list[idx]);
    const spanT = dx > 3 ? clamp(dx / step, 0, 2) : 0;
    const downDir = Math.abs(dy) > 10 ? dy >= 0 : Boolean(d.strumDown);
    applyStrum(group, downDir, spanT);
    d.ids = new Set(group.map((a: Note) => a[4]?.id));
    d.strummed = true;
    const dir = downDir ? "↓" : "↑";
    info.textContent =
      spanT > 0
        ? `Strum ${dir} · ${group.length} notes · ${Math.round(spanT * unit)} ticks`
        : "Strum cleared (unison)";
    drawNotes(d.list, d.ids);
  }
  function applyOnsetPin(d: Record<string, unknown>, posX: number): void {
    const note = d.note as Note;
    const m = (note[4] ??= {});
    const raw = (start + posX / step - note[0]) / Math.max(1 / unit, note[2]);
    const u = clamp(Math.round(raw * 100) / 100, 0, 0.85);
    if (d.kind === "vib-onset" && m.vibrato) {
      const v = m.vibrato as VibratoSpec;
      m.vibrato = [v[0], v[1], u];
      info.textContent = pitch(note[1]) + " · " + formatVibratoLabel(m.vibrato as VibratoSpec);
    } else if (d.kind === "trill-onset" && m.trill) {
      const tr = m.trill as TrillSpec;
      m.trill = [tr[0], tr[1], u];
      info.textContent = pitch(note[1]) + " · " + formatTrillLabel(m.trill as TrillSpec);
    }
  }
  function applyCrestOrTrillPin(
    d: Record<string, unknown>,
    pos: { y: number; p: number },
    dx: number
  ): void {
    const note = d.note as Note;
    const initStartU = typeof d.initStartU === "number" ? d.initStartU : undefined;
    if (d.kind === "vib-crest") {
      const midY = (rowIndex(rows, note[1]) + 0.5) * H;
      const spec = sculptVibratoCrest(
        note,
        midY,
        pos.y,
        dx,
        Number(d.initRate ?? 5.5),
        H,
        initStartU
      );
      info.textContent = spec
        ? pitch(note[1]) + " · " + formatVibratoLabel(spec)
        : "Vibrato cleared";
      return;
    }
    const spec = sculptTrillTarget(note, pos.p, dx, Number(d.initSteps ?? 6), initStartU);
    showKey(pos.p);
    audition(pos.p, note[3]);
    info.textContent = spec ? pitch(note[1]) + " · " + formatTrillLabel(spec) : "Trill cleared";
  }
  function applyWavePinGesture(
    d: Record<string, unknown>,
    pos: { x: number; y: number; p: number },
    dx: number
  ): boolean {
    const kind = String(d.kind ?? "");
    if (!WAVE_SCULPT_KINDS.has(kind)) return false;
    if (!d.dragged) return true;
    if (kind === "vib-onset" || kind === "trill-onset") applyOnsetPin(d, pos.x);
    else if (kind === "gate-tick") {
      const note = d.note as Note;
      const res = sculptNoteGate(
        note,
        (start + pos.x / step - note[0]) / Math.max(1 / unit, note[2])
      );
      info.textContent =
        pitch(note[1]) +
        " · Gate " +
        Math.round(res.gate * 100) +
        "%" +
        (res.staccato ? " (staccato)" : "");
    } else applyCrestOrTrillPin(d, pos, dx);
    drawNotes(d.list, d.ids);
    return true;
  }
  function toggleClassOnAttr(selector: string, attr: string, cls: string, match: string): void {
    for (const node of handleLayer.querySelectorAll(selector)) {
      node.classList.toggle(cls, node.getAttribute(attr) === match);
    }
  }
  function syncHoverHighlights(e: PointerEvent, el: HTMLElement | null): void {
    const target = e.target as Element | null;
    const sculptEl = target ? (target.closest("[data-sculpt]") as HTMLElement | null) : null;
    let hoverIdx = "";
    if (el) hoverIdx = el.dataset.midi || "";
    else if (sculptEl) hoverIdx = sculptEl.dataset.noteIdx || "";
    toggleClassOnAttr("[data-grip-idx]", "data-grip-idx", "hot", hoverIdx);
    toggleClassOnAttr("[data-wave-idx]", "data-wave-idx", "hot", hoverIdx);
    const chordTarget = target ? (target.closest("[data-chord-t]") as HTMLElement | null) : null;
    let hoverChordT = "";
    if (chordTarget) hoverChordT = chordTarget.dataset.chordT || "";
    else if (el) hoverChordT = String(q(notes[+el.dataset.midi!][0]));
    toggleClassOnAttr(".prChordLine", "data-chord-t", "chordHot", hoverChordT);
  }
  function syncTopRimBead(
    e: PointerEvent,
    el: HTMLElement | null,
    posX: number,
    onSculpt: boolean
  ): boolean {
    const onRim = Boolean(el && !onSculpt && view.tool === "Draw" && isTopRim(el, e, H));
    topBead.hidden = !onRim;
    if (!onRim || !el) return false;
    const n = notes[+el.dataset.midi!] as Note;
    const rawU = clamp((start + posX / step - n[0]) / Math.max(1 / unit, n[2]), 0, 0.85);
    const onsetU = rawU < 0.22 ? 0 : rawU;
    topBead.style.left = posX + "px";
    topBead.style.top = rowIndex(rows, n[1]) * H + 1 + "px";
    info.textContent = n[4]?.vibrato
      ? `${pitch(n[1])} · drag to adjust Vibrato depth/rate (onset stays at ${Math.round((n[4].vibrato as VibratoSpec)[2] * 100)}%)`
      : `${pitch(n[1])} · onset ${Math.round(onsetU * 100)}% · left-drag Vibrato · right-drag or top-left □ Trill`;
    return true;
  }
  function lanePoint(e: PointerEvent): { x: number; y: number; lvl: number; h: number; t: number } {
    const rect = ($(".prStems") as HTMLElement).getBoundingClientRect();
    const h = Math.max(44, rect.height || 82);
    const x = clamp(e.clientX - rect.left, 0, total * step);
    const y = clamp(e.clientY - rect.top, 0, h);
    return { x, y, lvl: dynYToLevel(y, h), h, t: start + x / step };
  }
  function syncDynHover(e: PointerEvent): boolean {
    if (view.attr !== "Velocity") {
      dynBead.hidden = true;
      return false;
    }
    const stemsEl = $(".prStems") as HTMLElement;
    const inside = stemsEl.contains(e.target as Node);
    const dynEl = inside
      ? ((e.target as Element).closest("[data-dyn]") as HTMLElement | null)
      : null;
    const hoverIdx = dynEl?.dataset.noteIdx ?? "";
    for (const node of stemsEl.querySelectorAll("[data-dyn-idx]")) {
      node.classList.toggle("hot", node.getAttribute("data-dyn-idx") === hoverIdx);
    }
    if (!dynEl) {
      dynBead.hidden = true;
      if (inside)
        info.textContent = "Drag across velocity bar to sweep phrase crescendo / decrescendo";
      return inside;
    }
    const n = notes[+hoverIdx] as Note | undefined;
    if (!n) return false;
    const onRim = dynEl.dataset.dyn === "rim";
    dynBead.hidden = !onRim;
    if (onRim) {
      const lp = lanePoint(e);
      const u = clamp((lp.t - n[0]) / Math.max(1 / unit, n[2]), 0, 1);
      const lvl = noteVelocityAt(n[3], n[4], u);
      dynBead.style.left = lp.x + "px";
      dynBead.style.top = dynLevelToY(lvl, lp.h) + "px";
      info.textContent = `${pitch(n[1])} · ${Math.round(lvl * 100)}% · drag to shape swell · right-drag crescendo/decrescendo`;
    } else {
      info.textContent = formatDynSummary(n, pitch(n[1])).status;
    }
    showKey(n[1]);
    return true;
  }
  function clearDynSculpt(dynEl: HTMLElement): void {
    const idx = Number(dynEl.dataset.noteIdx);
    const orig = notes[idx] as Note | undefined;
    if (!orig) return;
    const kind = dynEl.dataset.dyn;
    const pinIdx = Number(dynEl.dataset.pinIdx);
    edit(() => {
      const target = (g.notes[0] as Note[]).find((n) => n[4]?.id === orig[4]?.id);
      if (!target) return;
      if (kind === "pin") removeDynamicsPin(target, pinIdx);
      else if (target[4]) delete target[4].dynamics;
      choose([target]);
    });
  }
  function beginDynNoteGesture(
    dynEl: HTMLElement,
    e: PointerEvent,
    lp: { x: number; y: number; lvl: number; t: number }
  ): void {
    const idx = Number(dynEl.dataset.noteIdx);
    const listCopy = structuredClone(notes) as Note[];
    const noteCopy = listCopy[idx];
    if (!noteCopy) return;
    const noteId = String(noteCopy[4]?.id ?? "");
    const ids = selected.has(noteId) ? new Set(selected) : new Set([noteId]);
    const group = listCopy.filter((a) => ids.has(String(a[4]?.id ?? "")));
    const rawKind = dynEl.dataset.dyn || "body";
    const kind = e.button === 2 && rawKind === "rim" ? "dyn-ramp-note" : `dyn-${rawKind}`;
    gesture = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      start: point(e),
      kind,
      index: idx,
      note: noteCopy,
      list: listCopy,
      ids,
      group,
      baseBefore: group.map((a) => a[3]),
      pinsBefore: group.map((a) => {
        const pins = dynamicsPinsOf(a);
        return pins.length ? pins : null;
      }),
      pinIdx: Number(dynEl.dataset.pinIdx ?? 0),
      startT: lp.t,
      startLvl: lp.lvl,
      startX: lp.x,
      startY: lp.y,
    };
  }
  function startDynGesture(e: PointerEvent): boolean {
    if (view.attr !== "Velocity") return false;
    const stemsEl = $(".prStems") as HTMLElement;
    if (!stemsEl.contains(e.target as Node)) return false;
    const dynEl = (e.target as Element).closest("[data-dyn]") as HTMLElement | null;
    if (e.button === 2) {
      if (!dynEl) return false;
      e.preventDefault();
      dynBead.hidden = true;
      if (dynEl.dataset.dyn !== "rim") {
        clearDynSculpt(dynEl);
        return true;
      }
      panel.setPointerCapture(e.pointerId);
      beginDynNoteGesture(dynEl, e, lanePoint(e));
      return true;
    }
    if (e.button !== 0) return false;
    e.preventDefault();
    dynBead.hidden = true;
    panel.setPointerCapture(e.pointerId);
    const lp = lanePoint(e);
    if (e.shiftKey || !dynEl) {
      gesture = {
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        start: point(e),
        kind: "dyn-phrase",
        list: structuredClone(notes) as Note[],
        ids: new Set(selected),
        startT: lp.t,
        startLvl: lp.lvl,
        startX: lp.x,
        startY: lp.y,
      };
      return true;
    }
    beginDynNoteGesture(dynEl, e, lp);
    return true;
  }
  function applyDynGesture(d: Record<string, unknown>, e: PointerEvent): boolean {
    const kind = String(d.kind ?? "");
    if (!DYN_GESTURE_KINDS.has(kind)) return false;
    if (!d.dragged) return true;
    const lp = lanePoint(e);
    const note = d.note as Note | undefined;
    const res = applyDynDrag(
      d as unknown as DynDragContext,
      lp.t,
      lp.lvl,
      lp.x,
      lp.y,
      lp.h,
      note ? pitch(note[1]) : ""
    );
    info.textContent = res.status;
    $(".prLaneLabel output").textContent = res.short;
    if (res.phraseLine) {
      const [x0, y0, x1, y1] = res.phraseLine;
      dynRampLayer.hidden = false;
      dynRampLayer.innerHTML = phraseRampSvg(x0, y0, x1, y1, Math.round(total * step), lp.h);
    }
    drawNotes(d.list, d.ids);
    return true;
  }
  function toggleNoteShapedAccent(idx: number): void {
    const orig = notes[idx] as Note | undefined;
    if (!orig) return;
    edit(() => {
      const n = (g.notes[0] as Note[]).find((a) => a[4]?.id === orig[4]?.id);
      if (!n) return;
      toggleShapedAccent(n);
      choose([n]);
    });
  }
  function applyVibratoOrTrillDraw(
    d: Record<string, unknown>,
    pos: { p: number },
    dx: number,
    dy: number
  ): boolean {
    if (d.kind === "vibrato" || d.kind === "vib-start") {
      if (!d.dragged) return true;
      const note = d.note as [number, number, number, number, Record<string, unknown>];
      const spec = drawVibrato(note, Number(d.startU ?? 0), dy, dx, H);
      d.ids = new Set([note[4].id]);
      info.textContent = pitch(note[1]) + " · " + formatVibratoLabel(spec);
      drawNotes(d.list, d.ids);
      return true;
    }
    if (d.kind === "trill" || d.kind === "trill-start") {
      if (!d.dragged) return true;
      const note = d.note as [number, number, number, number, Record<string, unknown>];
      const fallback = nextScalePitchOffset(rows, note[1], dy > 0 ? 1 : -1);
      const spec = drawTrill(note, pos.p, Number(d.startU ?? 0), dx, fallback);
      d.ids = new Set([note[4].id]);
      showKey(pos.p);
      audition(pos.p, note[3]);
      info.textContent = pitch(note[1]) + " · " + formatTrillLabel(spec);
      drawNotes(d.list, d.ids);
      return true;
    }
    return false;
  }
  function applyDrawnExpressive(d: Record<string, any>, pos: any, dx: number, dy: number): boolean {
    if (d.kind === "strum") {
      if (d.dragged) applyStrumGesture(d, dx, dy);
      return true;
    }
    if (d.kind === "slur-dot") {
      applySlurGesture(d, pos);
      return true;
    }
    if (applyWavePinGesture(d, pos, dx)) return true;
    return applyVibratoOrTrillDraw(d, pos, dx, dy);
  }
  function move(e: any) {
    const pos = point(e),
      el = e.target.closest("[data-midi]");
    if (!gesture) {
      if (e.pointerType === "touch" || (view.pan && $(".panTool").offsetWidth)) {
        ghost.hidden = true;
        return;
      }
      const sheetHover = sheet.contains(e.target);
      const target = el || e.target.closest("[data-stem]");
      const onSculpt = Boolean(e.target.closest("[data-sculpt]"));
      ghost.hidden = !sheetHover || !!el || onSculpt || view.tool !== "Draw" || e.shiftKey;
      if (!ghost.hidden) {
        geometry(
          ghost,
          (pos.t - start) * step + 1,
          pos.row! * H + 1,
          Math.max(3, Math.min(duration, end - pos.t) * step - 2),
          H - 2
        );
        ghost.textContent = pitch(pos.p);
      }
      syncHoverHighlights(e, el);
      const onRim = syncTopRimBead(e, el, pos.x, onSculpt);
      if (el) el.style.cursor = noteCursor(view.tool, onRim, Boolean(e.altKey), edge(el, e));
      if (onRim) {
        showKey(notes[+el.dataset.midi][1]);
      } else if (syncDynHover(e)) {
        return;
      } else if (target) {
        const n = notes[+(target.dataset.midi ?? target.dataset.stem)];
        showKey(n[1]);
        display(n);
      } else if (sheetHover) {
        showKey(pos.p);
        info.textContent = label(pos.p) + "   ·   " + position(pos.t);
      } else showKey(null);
      return;
    }
    const d = gesture;
    if (d.pointer !== e.pointerId) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (d.kind !== "velocity" && Math.abs(dx) + Math.abs(dy) > 4) d.dragged = true;
    if (d.kind === "key") {
      showKey(pos.p);
      audition(pos.p, 0.8, true);
      return;
    }
    if (applyDynGesture(d, e)) return;
    if (applyDrawnExpressive(d, pos, dx, dy)) return;
    if (d.kind === "box") {
      const a = Math.min(pos.x, d.start.x),
        b = Math.max(pos.x, d.start.x);
      const lo = Math.min(pos.row!, d.start.row) * H;
      const hi = (Math.max(pos.row!, d.start.row) + 1) * H;
      geometry(box, a, lo, b - a, hi - lo);
      box.hidden = false;
      d.ids = new Set(d.additive ? selected : []);
      for (const n of notes) {
        const y = (rowIndex(rows, n[1]) + 0.5) * H;
        const x = (n[0] - start) * step;
        if (x < b && x + n[2] * step > a && y >= lo && y <= hi) d.ids.add(n[4].id);
      }
      drawNotes(notes, d.ids);
      info.textContent = d.ids.size + " selected";
      return;
    }
    if (d.kind === "erase") {
      for (const n of notes) {
        const x = (n[0] - start) * step;
        const hit = n[1] === pos.p && x <= pos.x && x + n[2] * step > pos.x;
        if (hit) d.ids.add(n[4].id);
      }
      drawNotes(
        notes.filter((n: any) => !d.ids.has(n[4].id)),
        new Set()
      );
      return;
    }
    if (d.kind === "velocity") {
      if (!d.dragged && dy === 0) return;
      d.dragged = true;
      dragVelocity(d.group, d.vel, dy);
      const v = Math.round(d.note[3] * 127);
      info.textContent = label(d.note[1]) + " · Velocity " + v;
      $(".prLaneLabel output").textContent = "Vel " + v;
      drawNotes(d.list, d.ids);
      return;
    }
    if (
      d.kind === "slide" ||
      (d.edge === "right" &&
        d.kind === "existing" &&
        view.tool === "Draw" &&
        Math.abs(dy) >= H * 0.6)
    ) {
      if (!d.dragged) return;
      d.kind = "slide";
      const src = notes[d.index],
        len = src[2],
        tick = 1 / unit;
      const at = clamp(d.from, 0, len - tick);
      const to = clamp(
        q(nearest(start + pos.x / step) - src[0]),
        Math.min(len, at + grid),
        end - src[0]
      );
      drawSlide(d.note, src, at, to, pos.p);
      d.ids = new Set([d.note[4].id]);
      showKey(pos.p);
      audition(pos.p, d.note[3]);
      info.textContent =
        pitch(src[1]) + " → " + pitch(pos.p) + " · " + +(pos.p - src[1]).toFixed(2) + " semitones";
      drawNotes(d.list, d.ids);
      return;
    }
    if (d.kind === "lane") {
      const rect = $(".prStems").getBoundingClientRect();
      const v = clamp((rect.bottom - e.clientY) / rect.height);
      d.group.forEach((n: any) => applyLane(n, view.attr, v));
      $(".prLaneLabel output").textContent = attrText(d.note);
    } else if (d.kind === "add") {
      if (d.dragged) {
        const a = Math.min(pos.t, d.start.t),
          b = Math.max(pos.t, d.start.t) + grid;
        d.note[0] = a;
        d.note[2] = q(Math.min(b, end) - a);
      }
    } else if (d.dragged) {
      d.group.forEach((n: any, i: any) => {
        n[0] = d.before[i][0];
        n[1] = d.before[i][1];
        n[2] = d.before[i][2];
      });
      shiftNotes(d.group, snapTime(dx / step), Math.round(dy / H), d.edge, end, rows, grid, start);
      if (!d.edge) audition(d.note[1], d.note[3]);
    }
    display(d.note);
    showKey(d.note[1]);
    drawNotes(d.list, d.ids);
  }
  panel.classList.toggle("panning", !!view.pan);
  function startStrumHandle(handleEl: HTMLElement, e: PointerEvent, listCopy: Note[]): void {
    const chordT = Number(handleEl.dataset.chordT);
    const chordMid = Number(handleEl.dataset.chordMid);
    const pos = point(e);
    const indices = (notes as Note[])
      .map((n, i) => (q(n[0]) === chordT ? i : -1))
      .filter((i) => i >= 0);
    gesture = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      start: pos,
      kind: "strum",
      fromHandle: true,
      strumDown: pos.y >= chordMid,
      list: listCopy,
      ids: new Set(indices.map((i) => String(listCopy[i][4]?.id ?? ""))),
      strumIndices: indices,
    };
  }
  function clearChordStrum(chordT: number): void {
    const group = (notes as Note[]).filter((n) => q(n[0]) === chordT);
    if (!group.some((n) => typeof n[4]?.strum === "number" && n[4].strum > 0)) return;
    edit(() => {
      const ids = new Set(group.map((n) => String(n[4]?.id ?? "")));
      const targets = (g.notes[0] as Note[]).filter((n) => ids.has(String(n[4]?.id ?? "")));
      for (const n of targets) if (n[4]) delete n[4].strum;
      choose(targets);
    });
  }
  function clearNoteSculpt(idx: number, kind: string): void {
    const orig = notes[idx] as Note | undefined;
    if (!orig) return;
    const probe = structuredClone(orig);
    if (!clearNoteEffect(probe, kind)) return;
    edit(() => {
      const target = (g.notes[0] as Note[]).find((n) => n[4]?.id === orig[4]?.id);
      if (target) clearNoteEffect(target, kind);
      choose(target ? [target] : []);
    });
  }
  function startNoteSculpt(
    kind: string,
    sculptEl: HTMLElement,
    e: PointerEvent,
    listCopy: Note[]
  ): void {
    const idx = Number(sculptEl.dataset.noteIdx);
    const noteCopy = listCopy[idx];
    if (!noteCopy) return;
    const noteId = String(noteCopy[4]?.id ?? "");
    const vib = noteCopy[4]?.vibrato as VibratoSpec | undefined;
    const tri = noteCopy[4]?.trill as TrillSpec | undefined;
    gesture = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      start: point(e),
      kind,
      fromHandle: true,
      index: idx,
      note: noteCopy,
      list: listCopy,
      ids: new Set([noteId]),
      initRate: vib ? vib[1] : 5.5,
      initSteps: tri ? tri[1] : 6,
      initStartU: initialSculptStartU(kind, vib, tri),
      startU: initialSculptStartU(kind, vib, tri),
    };
  }
  function startSculptGesture(sculptEl: HTMLElement, e: PointerEvent): boolean {
    const kind = sculptEl.dataset.sculpt;
    if (!kind) return false;
    if (e.button === 2) {
      e.preventDefault();
      topBead.hidden = true;
      if (kind === "strum") clearChordStrum(Number(sculptEl.dataset.chordT));
      else clearNoteSculpt(Number(sculptEl.dataset.noteIdx), kind);
      return true;
    }
    if (e.button !== 0) return false;
    e.preventDefault();
    topBead.hidden = true;
    panel.setPointerCapture(e.pointerId);
    const listCopy = structuredClone(notes) as Note[];
    if (kind === "strum") startStrumHandle(sculptEl, e, listCopy);
    else {
      if (kind === "slur-dot" || kind === "trill-start" || kind === "vib-start") {
        handleLayer.hidden = true;
      }
      startNoteSculpt(kind, sculptEl, e, listCopy);
    }
    return true;
  }
  function down(e: any) {
    if (view.pan && $(".panTool").offsetWidth && sheet.contains(e.target)) return;
    if (!gesture && startDynGesture(e)) return;
    const sculptEl = e.target.closest("[data-sculpt]") as HTMLElement | null;
    if (sculptEl && !gesture && startSculptGesture(sculptEl, e)) return;
    const key = e.target.closest("[data-pitch]"),
      el = e.target.closest("[data-midi]"),
      stem = e.target.closest("[data-stem]");
    if (e.button === 2 && el && e.target.closest(".prCurve circle")) {
      e.preventDefault();
      topBead.hidden = true;
      clearNoteSculpt(+el.dataset.midi, "slide");
      return;
    }
    if (ruler.contains(e.target) && !e.button) {
      e.preventDefault();
      const t = clamp(
        nearest(start + (e.clientX - ruler.getBoundingClientRect().left) / step),
        start,
        end - 1 / unit
      );
      setCursor(t);
      ruler.querySelector(".prCaret").style.left = timeX(t) + "px";
      api.seek(t / (bar * g.bars));
      return;
    }
    if (gesture || ![0, 2].includes(e.button) || (!key && !sheet.contains(e.target) && !stem))
      return;
    e.preventDefault();
    ghost.hidden = true;
    topBead.hidden = true;
    lastAudition = null;
    const pos = point(e),
      index = +(el?.dataset.midi ?? stem?.dataset.stem),
      n = notes[index],
      id = n?.[4].id;
    if ((e.button === 2 && !el) || (!key && !stem && !el && view.tool === "Slide" && !e.shiftKey))
      return;
    if (el && e.shiftKey && !e.button) {
      anchorSurviving(n[1]);
      edit(() => {
        g.notes[0] = g.notes[0].filter((a: any) => a !== n);
        choose(sel.filter((a: any) => a !== n));
      });
      return;
    }
    if (el && (e.ctrlKey || e.metaKey) && !e.button) {
      const ids = new Set(selected);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      pick(notes.filter((n: any) => ids.has(n[4].id)));
      return;
    }
    panel.setPointerCapture(e.pointerId);
    const d: Record<string, any> = (gesture = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      start: pos,
      ids: new Set(),
      additive: e.shiftKey,
    });
    if (key) {
      d.kind = "key";
      showKey(+key.dataset.pitch);
      audition(+key.dataset.pitch, 0.8, true);
      return;
    }
    if (!stem && !e.button && view.tool === "Erase") {
      d.kind = "erase";
      if (id) d.ids.add(id);
      move(e);
      return;
    }
    if (!n && (e.shiftKey || view.tool === "Select")) {
      d.kind = "box";
      if (e.shiftKey) d.ids = new Set(selected);
      return;
    }
    d.list = structuredClone(notes);
    if (!n) {
      d.kind = "add";
      d.note = identity([
        [pos.t, pos.p, q(Math.min(duration, end - pos.t)), 0.8, { voice: inputVoice }],
      ])[0];
      d.list.push(d.note);
      d.ids.add(d.note[4].id);
      audition(pos.p);
    } else {
      const onSlideDot = Boolean(e.target.closest(".prCurve circle"));
      const onRim = Boolean(el && !stem && isTopRim(el, e, H));
      d.kind = pickNoteKind(
        view.tool,
        Boolean(stem),
        e.button === 2,
        Boolean(e.altKey),
        onSlideDot,
        onRim
      );
      d.index = index;
      d.note = d.list[index];
      d.ids = selected.has(id) ? new Set(selected) : new Set([id]);
      d.group = d.list.filter((a: any) => d.ids.has(a[4].id));
      d.before = d.group.map((a: any) => a.slice(0, 3));
      d.edge = el ? edge(el, e) : "";
      d.vel = d.group.map((a: any) => a[3]);
      d.from = d.kind === "slide" && !onSlideDot ? q(pos.t - n[0]) : q(Math.max(0, n[2] - grid));
      const rawU = clamp((start + pos.x / step - n[0]) / Math.max(1 / unit, n[2]), 0, 0.85);
      d.startU = rawU < 0.22 ? 0 : rawU;
      preserveExistingWaveOnRim(d, n);
      if (d.kind === "existing" && !api.isPlaying()) audition(n[1], n[3]);
    }
    move(e);
  }
  function toggleChordStrumClick(d: Record<string, unknown>): void {
    const indices = (d.strumIndices as number[] | undefined) || [];
    if (!d.fromHandle || indices.length < 2) return;
    const list = d.list as Note[];
    const group = indices.map((idx) => list[idx]);
    const hadStrum = group.some((n) => typeof n[4]?.strum === "number" && n[4].strum > 0);
    applyStrum(
      group as Array<[number, number, number, number, Record<string, unknown>]>,
      Boolean(d.strumDown),
      hadStrum ? 0 : 28 / unit
    );
    d.strummed = true;
  }
  function finishUndraggedSculpt(d: Record<string, unknown>): boolean {
    const kind = String(d.kind ?? "");
    if (kind === "strum") {
      toggleChordStrumClick(d);
      return false;
    }
    if (WAVE_SCULPT_KINDS.has(kind) || DYN_GESTURE_KINDS.has(kind) || kind === "trill") {
      drawNotes(notes, selected);
      return true;
    }
    if (kind === "vibrato") {
      const note = d.note as Note;
      setCursor(note[0]);
      pick([note]);
      return true;
    }
    if (CLICK_TOGGLE_KINDS.has(kind)) {
      if (!toggleDefaultContourOnClick(d, d.list as Note[], rows)) {
        drawNotes(notes, selected);
        return true;
      }
    }
    return false;
  }
  function finish(e: any) {
    const d = gesture;
    if (!d || e.pointerId !== d.pointer) return;
    if (e.type === "pointerup" && (e.clientX !== d.x || e.clientY !== d.y)) move(e);
    gesture = null;
    box.hidden = true;
    strumLayer.hidden = true;
    strumLayer.innerHTML = "";
    dynRampLayer.hidden = true;
    dynRampLayer.innerHTML = "";
    dynBead.hidden = true;
    showKey(null);
    clearHint();
    $(".prLaneLabel output").textContent = "";
    if (e.type !== "pointerup") {
      drawNotes(notes, selected);
      $(".prLaneLabel output").textContent = "";
      return;
    }
    if (d.kind === "key") return;
    if (!d.dragged && finishUndraggedSculpt(d)) return;
    if (d.kind === "strum" && !d.strummed) {
      drawNotes(notes, selected);
      return;
    }
    if (d.kind === "slur-dot" && d.dragged) {
      if (!d.slurTarget) {
        drawNotes(notes, selected);
        return;
      }
      applySlurLink(d.note, d.slurTarget);
    }
    if (d.kind === "velocity") {
      $(".prLaneLabel output").textContent = "";
      if (!d.dragged) return;
    }
    if (d.kind === "box") {
      pick(notes.filter((n: any) => d.ids.has(n[4].id)));
      return;
    }
    if (d.kind === "erase") {
      const dead = d.ids;
      if (dead.size) {
        anchorSurviving(d.start.p);
        edit(() => {
          g.notes[0] = g.notes[0].filter((n: any) => !dead.has(n[4].id));
          choose([]);
        });
      }
      return;
    }
    if (d.kind === "existing" && !d.dragged) {
      setCursor(d.note[0]);
      pick([d.note]);
      return;
    }
    anchorAt(d.note?.[1]);
    edit(() => {
      const changes = new Map(d.list.map((a: any) => [a[4].id, a]));
      g.notes[0] = g.notes[0].map((n: any) => changes.get(n[4].id) || n);
      if (d.kind === "add") g.notes[0].push(d.note);
      if (d.note && d.kind !== "velocity") setCursor(q(d.note[0] + d.note[2]));
      choose(d.list.filter((n: any) => d.ids.has(n[4].id)));
    });
  }
  const zoom = (ratio: any) => {
    const center = scroll.clientWidth / 2;
    const mid = (scroll.scrollLeft + center) / step;
    view.zoom = clamp(view.zoom * ratio, 1, 128);
    const nextStep = (scroll.clientWidth * view.zoom) / total;
    view.left = Math.max(0, mid - center / nextStep);
    redraw();
  };
  function key(e: any) {
    if (gesture) return false;
    const k = e.key.toLowerCase(),
      ctrl = e.metaKey || e.ctrlKey;
    const cmd = ctrl
      ? ({ a: "All", c: "Copy", v: "Paste", d: "Duplicate" } as Record<string, string>)[k]
      : ({ delete: "Delete", backspace: "Delete", q: "Quantize" } as Record<string, string>)[k];
    if (cmd) {
      const el = panel.querySelector('[data-cmd="' + cmd + '"]');
      if (el) el.click();
      return true;
    }
    if (ctrl) return false;
    if (Object.hasOwn(toolKeys, k)) {
      view.pan = false;
      view.tool = toolKeys[k];
      redraw();
      return true;
    }
    if (k === "escape") {
      if (details && !details.hidden) toggleDetails(false);
      else pick([]);
      return true;
    }
    if (k.startsWith("arrow") && sel.length) {
      const dx = ({ arrowleft: -grid, arrowright: grid } as Record<string, number>)[k] || 0;
      const dy = ({ arrowup: -1, arrowdown: 1 } as Record<string, number>)[k] || 0;
      edit(() => arrowShift(sel, dx, dy, !!e.shiftKey, end, rows, grid, start));
      if (dy && view.preview) preview(sel[0][1], sel[0][3]);
      return true;
    }
    return false;
  }
  function closeMenus(e: any) {
    for (const el of all("details[open]")) if (!el.contains(e.target)) el.open = false;
    if (details && !details.hidden && !e.target.closest('.noteDetails,[data-pr="details"]'))
      toggleDetails(false);
  }
  function handleToolbarAction(k: string): void {
    if (k === "longer" || k === "shorter") return;
    if (k === "Up" || k === "Down") {
      const target = clamp(view.center + (k === "Up" ? 12 : -12), 0, 127);
      scroll.scrollTop =
        (rows.filter((p) => p > target).length + 0.5) * H - scroll.clientHeight / 2;
      return;
    }
    if (k === "details") return toggleDetails(details.hidden);
    if (k === "Plus" || k === "Minus") return zoom(k === "Plus" ? 2 : 0.5);
    if (k === "Fit") resetRoll();
    if (k === "Fold") {
      view.fold = !view.fold;
      view.span = null;
    }
    if (k === "Listen") view.preview = !view.preview;
    if (k === "Pan") view.pan = !view.pan;
    if (tools.includes(k)) {
      view.pan = false;
      view.tool = k;
    }
    redraw();
  }
  root.querySelector(".desk").addEventListener(
    "click",
    (e: any) => {
      if (e.target.closest(".prMenu button")) e.target.closest("details").open = false;
      const k = e.target.closest("[data-pr]")?.dataset.pr;
      if (k) handleToolbarAction(k);
    },
    options
  );
  panel.addEventListener(
    "change",
    (e: any) => {
      const k = e.target.dataset.prfield,
        v = e.target.value;
      if (!k) return;
      if (k === "Snap") setSnap(v);
      if (k === "Length") view.length = v;
      if (k === "Root" || k === "Scale") {
        view.span = null;
        const field = k.toLowerCase();
        return api.writeNotes(
          () => (g.gen = { ...g.gen, [field]: k === "Root" ? roots.indexOf(v) : v })
        );
      }
      if (k === "Expression") view.attr = v;
      redraw();
    },
    options
  );
  $('[data-prfield="Expression"]').value = view.attr;
  $(".prLaneLabel output").textContent = "";
  ghost.hidden = true;
  box.hidden = true;
  panel.oncontextmenu = (e: any) => e.preventDefault();
  panel.onpointerdown = down;
  panel.onpointermove = move;
  panel.onpointerup = panel.onpointercancel = panel.onlostpointercapture = finish;
  panel.onpointerleave = () => {
    if (!gesture) {
      showKey(null);
      clearHint();
      ghost.hidden = true;
      topBead.hidden = true;
      dynBead.hidden = true;
    }
  };
  panel.ondblclick = (e: MouseEvent) => {
    const target = e.target as Element | null;
    if (!target) return;
    const dynHit = target.closest('[data-dyn="body"], [data-dyn="rim"]') as HTMLElement | null;
    if (dynHit) {
      toggleNoteShapedAccent(Number(dynHit.dataset.noteIdx));
      return;
    }
    if (target.closest("[data-sculpt], .prCurve circle")) return;
    const el = target.closest("[data-midi]") as HTMLElement | null;
    if (!el || view.tool === "Erase") return;
    toggleNoteShapedAccent(Number(el.dataset.midi));
  };
  scroll.onscroll = syncScroll;
  keys.onwheel = (e: any) => {
    e.preventDefault();
    scroll.scrollTop += e.deltaY;
  };
  let dims = "";
  const resize = () => {
    const size = scroll.clientWidth + "x" + scroll.clientHeight;
    if (scroll.isConnected && !gesture && dims !== size) {
      dims = size;
      layout();
    }
  };
  observer = new ResizeObserver(resize);
  observer.observe(scroll);
  clearHint();
  resize();
  document.addEventListener("pointerdown", closeMenus);
  active = {
    frame,
    key,
    busy,
    disconnect() {
      showKey(null);
      controller.abort();
      observer.disconnect();
      document.removeEventListener("pointerdown", closeMenus);
    },
  };
}
