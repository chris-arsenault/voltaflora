import { spectrumRanges } from "../components/spectrumPlot";
import type { Lane, Mapping, ModuleDefinition, ModuleNode, Patch } from "../engine/model";
import { help } from "../components/hints";
import { renderMarkdown } from "../components/markdown";
import { isAnalogFilter, resolveAnalog, supportsAnalog } from "../modules/analog";
import {
  DEFAULT_NOTES_TEXT,
  MAX_BUS_INPUTS,
  MAX_BUS_LANES,
  MAX_NOTES_LENGTH,
  defaultLaneName,
  isBusLikeType,
  normalizeBusLanes,
  syncBusParams,
} from "../modules/patchUtilities";
import { signature } from "../engine/voices";
import { moduleTitle } from "../modules/moduleNames";
import { types } from "../modules/modules";
import { btn, esc, icon } from "./dom";
import { compEjectButton } from "./compCard";
import { checkpoint, sync, update } from "./history";
import type { Command } from "./installActions";
import { cname, graphForId, node } from "./selection";
import { studioState } from "./state";

export function spectrumRangeSelect(id: string): string {
  const current = studioState.spectrumRanges.get(id) ?? "music";
  const options = spectrumRanges.map(
    ([value, label]) =>
      `<option value="${value}"${value === current ? " selected" : ""}>${label}</option>`
  );
  return `<select class="spectrum-range" data-spectrum-range aria-label="Spectrum range">${options.join("")}</select>`;
}

const editingNotes = new Set<string>();

export interface CardHelpers {
  jack: (n: ModuleNode, side: string, k: string, v: unknown, label?: string) => string;
  knob: (n: ModuleNode, k: string) => string;
  optionsBtn: (n: ModuleNode) => string;
  miniBtn: (n: ModuleNode, d: ModuleDefinition) => string;
}

export function analogHeaderButton(n: ModuleNode): string {
  if (!supportsAnalog(n.t)) return "";
  const activeOn = Boolean(n.analog?.on);
  return (
    `<button type="button" class="analogPill ${activeOn ? "active" : "ghost"}" ` +
    `aria-label="${activeOn ? "Disable" : "Enable"} analog emulation on ${esc(cname(n.id))}" ` +
    `aria-pressed="${activeOn}" data-do="analog:${n.id}" ` +
    help({
      title: activeOn ? "Analog emulation · On" : "Analog emulation",
      body: isAnalogFilter(n.t)
        ? "Toggle 2×-oversampled ZDF circuit saturation and per-voice tolerance. Open module options (···) to select OTA, Ladder, MS-20 or SEM."
        : "Toggle free-running phase, capacitor curvature, and per-voice tolerance & thermal drift. Open module options (···) to tune.",
    }) +
    `>ANA</button>`
  );
}

function notesControls(n: ModuleNode, isEditing: boolean, wide: boolean): string {
  const name = cname(n.id);
  const editLabel = (isEditing ? "Render Markdown for " : "Edit ASCII Markdown for ") + name;
  const wideLabel = (wide ? "Use single-card width for " : "Span full rack row for ") + name;
  return (
    btn(
      "noteEdit:" + n.id,
      isEditing ? "Done" : "Edit",
      isEditing ? "" : "editName",
      isEditing ? "active" : "ghost",
      editLabel
    ) +
    btn("noteWide:" + n.id, wide ? "Card" : "Row", "expand", wide ? "active" : "ghost", wideLabel) +
    btn("remove:" + n.id, "", "trash", "ghost removeModule", "Delete " + name)
  );
}

export function renderNotesCard(
  n: ModuleNode,
  d: ModuleDefinition,
  helpers: CardHelpers,
  subtitleHtml = ""
): string {
  const mini = helpers.miniBtn(n, d);
  if (n.mini) {
    return (
      `<article data-id="${n.id}" class="module narrow notesCard" style="--c:${d.color}">` +
      `${mini}</article>`
    );
  }
  const isEditing = editingNotes.has(n.id);
  const rawText = typeof n.text === "string" ? n.text : DEFAULT_NOTES_TEXT;
  const wide = Boolean(n.wide);
  const selected = studioState.sel.includes(n.id) ? "selected" : "";
  const body = isEditing
    ? `<textarea class="notesEditor" data-note-text="${n.id}" maxlength="${MAX_NOTES_LENGTH}" ` +
      `aria-label="Edit ${esc(cname(n.id))} Markdown" spellcheck="false">${esc(rawText)}</textarea>`
    : `<div class="notesBody markdownView">${renderMarkdown(rawText)}</div>`;

  return (
    `<article data-id="${n.id}" class="module notesCard ${wide ? "fullRow " : ""}${selected}" style="--c:${d.color}">` +
    `<div class="title" data-move-module>` +
    `${icon("notes")}<span class="modName" data-hint="${esc(d.name)}">${esc(moduleTitle(n, d.name))}</span>` +
    `<div class="grow"></div>${compEjectButton(n)}${notesControls(n, isEditing, wide)}${mini}</div>` +
    `${subtitleHtml}${body}</article>`
  );
}

function renderSingleBusLane(
  n: ModuleNode,
  sig: ModuleDefinition,
  laneIdx: number,
  laneCount: number,
  laneName: string,
  inputCount: number,
  helpers: CardHelpers
): string {
  const prefix = "L" + (laneIdx + 1);
  const inJacks: string[] = [];
  for (let j = 1; j <= inputCount; j++) {
    const key = prefix + "In" + j;
    inJacks.push(helpers.jack(n, "inputs", key, sig.inputs[key], "In " + j));
  }
  const decBtn =
    inputCount > 1
      ? btn(
          `busInDec:${n.id}:${laneIdx}`,
          "−",
          "",
          "ghost busStep",
          `Remove input ${inputCount} on ${laneName}`
        )
      : "";
  const incBtn =
    inputCount < MAX_BUS_INPUTS
      ? btn(
          `busInInc:${n.id}:${laneIdx}`,
          "+",
          "",
          "ghost busStep",
          `Add summed input on ${laneName}`
        )
      : "";
  const rmLaneBtn =
    laneCount > 1
      ? btn(`busLaneRm:${n.id}:${laneIdx}`, "×", "", "ghost busStep", `Remove bus lane ${laneName}`)
      : "";
  const outMono = helpers.jack(n, "outputs", prefix + "Out", sig.outputs[prefix + "Out"], "Sum");
  const outStereo = helpers.jack(
    n,
    "outputs",
    prefix + "Pair",
    sig.outputs[prefix + "Pair"],
    "Stereo"
  );

  return (
    `<div class="busLane" data-bus-lane="${laneIdx}">` +
    `<div class="busLaneHead">` +
    `<input class="busLaneName" maxlength="24" data-bus-name="${n.id}:${laneIdx}" ` +
    `aria-label="Bus lane ${laneIdx + 1} name" value="${esc(laneName)}">` +
    `<span class="busInControls">${decBtn}<small>${inputCount} in</small>${incBtn}${rmLaneBtn}</span>` +
    `</div>` +
    `<div class="busLaneJacks">` +
    `<div class="busInputs">${inJacks.join("")}</div>` +
    `<div class="busTrim">${helpers.knob(n, prefix + "Level")}</div>` +
    `<div class="busOutputs">${outMono}${outStereo}</div>` +
    `</div></div>`
  );
}

export function renderBusCard(
  n: ModuleNode,
  d: ModuleDefinition,
  helpers: CardHelpers,
  subtitleHtml = ""
): string {
  const lanes = normalizeBusLanes(n.lanes);
  const sig = signature(n, types[n.t]);
  const mini = helpers.miniBtn(n, d);
  const selected = studioState.sel.includes(n.id) ? "selected" : "";
  if (n.mini) {
    const allIn = Object.entries(sig.inputs)
      .map(([k, pv]) => helpers.jack(n, "inputs", k, pv))
      .join("");
    const allOut = Object.entries(sig.outputs)
      .map(([k, pv]) => helpers.jack(n, "outputs", k, pv))
      .join("");
    return (
      `<article data-id="${n.id}" class="module busBar busMini ${selected}" style="--c:${d.color}">` +
      `<div class="title" data-move-module>${icon("bus")}<span class="modName">${esc(moduleTitle(n, d.name))}</span>` +
      `<span class="busRule"></span>${mini}</div>` +
      `<div class="jacks">${allIn}<div class="grow"></div>${allOut}</div></article>`
    );
  }
  const addLane =
    lanes.length < MAX_BUS_LANES
      ? btn("busLaneAdd:" + n.id, "Lane", "add", "soft", "Add independent bus lane")
      : "";
  const remove = btn("remove:" + n.id, "", "trash", "ghost removeModule", "Delete " + cname(n.id));
  const laneHtml = lanes
    .map((lane, idx) =>
      renderSingleBusLane(n, sig, idx, lanes.length, lane.name, lane.inputs, helpers)
    )
    .join("");

  return (
    `<article data-id="${n.id}" class="module busBar fullRow ${selected}" style="--c:${d.color}">` +
    `<div class="title busTitle" data-move-module>` +
    `${icon("bus")}<span class="modName" data-hint="${esc(d.name)}">${esc(moduleTitle(n, d.name))}</span>` +
    `<span class="busRule" aria-hidden="true"></span>` +
    `${addLane}${compEjectButton(n)}${helpers.optionsBtn(n)}${remove}${mini}</div>` +
    `${subtitleHtml}<div class="busLanes">${laneHtml}</div></article>`
  );
}

function remapSocketAfterLaneRemoval(
  socket: string,
  nodeId: string,
  removedIdx: number
): string | null {
  const prefix = nodeId + ".L";
  if (!socket.startsWith(prefix)) return socket;
  const rest = socket.slice(prefix.length);
  const match = /^(\d+)(In\d+|Out|Pair|Level)$/.exec(rest);
  if (!match) return socket;
  const oneBased = Number(match[1]);
  const zeroIdx = oneBased - 1;
  if (zeroIdx === removedIdx) return null;
  if (zeroIdx < removedIdx) return socket;
  return `${nodeId}.L${oneBased - 1}${match[2]}`;
}

function prunePortReferences(graph: Patch, portId: string): void {
  graph.wires = graph.wires.filter(([a, b]) => a !== portId && b !== portId);
  graph.mods = graph.mods.filter(
    (m: Mapping) => m.src !== portId && m.dest !== portId && m.via !== portId
  );
  graph.lanes = graph.lanes.map((ls: Lane[]) => ls.filter((l: Lane) => l.dest !== portId));
}

function reindexGraphForLaneRemoval(graph: Patch, n: ModuleNode, removedIdx: number): void {
  graph.wires = graph.wires.flatMap(([a, b]) => {
    const na = remapSocketAfterLaneRemoval(a, n.id, removedIdx);
    const nb = remapSocketAfterLaneRemoval(b, n.id, removedIdx);
    return na && nb ? [[na, nb] as [string, string]] : [];
  });
  graph.mods = graph.mods.flatMap((m: Mapping) => {
    const src = remapSocketAfterLaneRemoval(m.src, n.id, removedIdx);
    const dest = remapSocketAfterLaneRemoval(m.dest, n.id, removedIdx);
    const via = m.via ? remapSocketAfterLaneRemoval(m.via, n.id, removedIdx) : undefined;
    if (!src || !dest || (m.via && !via)) return [];
    return [{ ...m, src, dest, ...(via ? { via } : {}) }];
  });
  graph.lanes = graph.lanes.map((ls: Lane[]) =>
    ls.flatMap((l: Lane) => {
      const dest = remapSocketAfterLaneRemoval(l.dest, n.id, removedIdx);
      return dest ? [{ ...l, dest }] : [];
    })
  );
  if (Array.isArray(graph.locks)) {
    graph.locks = graph.locks.flatMap((k: string) => {
      const mapped = remapSocketAfterLaneRemoval(k, n.id, removedIdx);
      return mapped ? [mapped] : [];
    });
  }
}

function handleToggleAnalog({ key }: Command): void {
  const n = node(key);
  if (!n || !supportsAnalog(n.t)) return;
  const filter = isAnalogFilter(n.t);
  const base = resolveAnalog(n.analog, filter);
  update(() => {
    n.analog = {
      on: !base.on,
      tol: base.tol,
      drift: base.drift,
      warmth: base.warmth,
      ...(filter ? { circuit: base.circuit } : {}),
      ...(n.t === "filter" ? { track: base.track } : {}),
    };
  });
}

function handleNoteEdit({ key }: Command): void {
  const n = node(key);
  if (!n || n.t !== "notes") return;
  if (editingNotes.has(key)) editingNotes.delete(key);
  else editingNotes.add(key);
  update(() => {
    n.text ??= DEFAULT_NOTES_TEXT;
  });
  if (editingNotes.has(key)) {
    const area = document.querySelector<HTMLTextAreaElement>(`[data-note-text="${key}"]`);
    area?.focus();
  }
}

function handleNoteWide({ key }: Command): void {
  const n = node(key);
  if (!n || n.t !== "notes") return;
  update(() => {
    n.wide = !n.wide;
  });
}

function handleBusLaneAdd({ key }: Command): void {
  const n = node(key);
  if (!n || !isBusLikeType(n.t)) return;
  const lanes = normalizeBusLanes(n.lanes, n.t);
  if (lanes.length >= MAX_BUS_LANES) return;
  update(() => {
    lanes.push({ name: defaultLaneName(lanes.length), inputs: n.t === "compin" ? 1 : 2 });
    n.lanes = lanes;
    syncBusParams(n);
  });
}

function handleBusLaneRm({ key, detail }: Command): void {
  const n = node(key);
  const idx = Number(detail);
  if (!n || !isBusLikeType(n.t) || !Number.isInteger(idx)) return;
  const lanes = normalizeBusLanes(n.lanes, n.t);
  if (lanes.length <= 1 || idx < 0 || idx >= lanes.length) return;
  const graph = graphForId(key);
  update(() => {
    const oldLevels = lanes.map((_, i) => n.p["L" + (i + 1) + "Level"] ?? 0.5);
    lanes.splice(idx, 1);
    oldLevels.splice(idx, 1);
    n.lanes = lanes;
    n.p = Object.fromEntries(oldLevels.map((v, i) => ["L" + (i + 1) + "Level", v]));
    reindexGraphForLaneRemoval(graph, n, idx);
  });
}

function handleBusInInc({ key, detail }: Command): void {
  const n = node(key);
  const idx = Number(detail);
  if (!n || !isBusLikeType(n.t) || !Number.isInteger(idx)) return;
  const lanes = normalizeBusLanes(n.lanes, n.t);
  if (!lanes[idx] || lanes[idx].inputs >= MAX_BUS_INPUTS) return;
  update(() => {
    lanes[idx].inputs += 1;
    n.lanes = lanes;
    syncBusParams(n);
  });
}

function handleBusInDec({ key, detail }: Command): void {
  const n = node(key);
  const idx = Number(detail);
  if (!n || !isBusLikeType(n.t) || !Number.isInteger(idx)) return;
  const lanes = normalizeBusLanes(n.lanes, n.t);
  if (!lanes[idx] || lanes[idx].inputs <= 1) return;
  const graph = graphForId(key);
  const droppedPort = `${n.id}.L${idx + 1}In${lanes[idx].inputs}`;
  update(() => {
    lanes[idx].inputs -= 1;
    n.lanes = lanes;
    syncBusParams(n);
    prunePortReferences(graph, droppedPort);
  });
}

export function bindNoteAndBusInputs(root: HTMLElement): void {
  for (const area of root.querySelectorAll<HTMLTextAreaElement>("[data-note-text]")) {
    const id = area.dataset.noteText!;
    let recorded = false;
    area.oninput = (ev) => {
      ev.stopPropagation();
      const target = node(id);
      if (!target) return;
      if (!recorded) {
        checkpoint();
        recorded = true;
      }
      target.text = area.value.slice(0, MAX_NOTES_LENGTH);
      sync();
    };
  }
  for (const input of root.querySelectorAll<HTMLInputElement>("[data-bus-name]")) {
    const [id, rawIdx] = input.dataset.busName!.split(":");
    const idx = Number(rawIdx);
    input.onchange = (ev) => {
      ev.stopPropagation();
      const target = node(id);
      if (!target || !isBusLikeType(target.t)) return;
      const lanes = normalizeBusLanes(target.lanes, target.t);
      if (!lanes[idx]) return;
      const nextName = input.value.trim().slice(0, 24) || defaultLaneName(idx);
      input.value = nextName;
      checkpoint();
      lanes[idx].name = nextName;
      target.lanes = lanes;
      sync();
    };
  }
}

export const rackCardCommands = {
  analog: handleToggleAnalog,
  noteEdit: handleNoteEdit,
  noteWide: handleNoteWide,
  busLaneAdd: handleBusLaneAdd,
  busLaneRm: handleBusLaneRm,
  busInInc: handleBusInInc,
  busInDec: handleBusInDec,
};
