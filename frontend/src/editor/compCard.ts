import type { ModuleDefinition, ModuleNode, Patch } from "../engine/model";
import { signature } from "../engine/voices";
import { moduleTitle } from "../modules/moduleNames";
import { types } from "../modules/modules";
import {
  BUS_LANE_KINDS,
  MAX_BUS_INPUTS,
  MAX_BUS_LANES,
  isHiddenCompChild,
  normalizeBusLanes,
  type BusLane,
  type BusLaneKind,
} from "../modules/patchUtilities";
import { btn, esc, icon } from "./dom";
import { draw } from "./draw";
import { checkpoint, sync, update } from "./history";
import type { Command } from "./installActions";
import type { CardHelpers } from "./rackCards";
import { cname, graphForId, node } from "./selection";
import { studioState } from "./state";

export interface CompRailHelpers {
  jack: CardHelpers["jack"];
  knob: CardHelpers["knob"];
}

export function findCompOut(graph: Patch, compId: string): ModuleNode | undefined {
  return graph.nodes.find((x) => x.t === "compout" && x.comp === compId);
}

export function compMembers(graph: Patch, compId: string): ModuleNode[] {
  return graph.nodes.filter((x) => x.comp === compId && x.t !== "compout");
}

export { isHiddenCompChild };

export function compEjectButton(n: ModuleNode): string {
  if (!studioState.openComp || n.comp !== studioState.openComp) return "";
  return btn(
    "compEject:" + n.id,
    "Out",
    "export",
    "ghost compEject",
    "Move " + cname(n.id) + " back to parent rack"
  );
}

function renderCollapsedInputs(
  n: ModuleNode,
  sig: ModuleDefinition,
  lanes: BusLane[],
  helpers: CardHelpers
): string {
  return lanes
    .map((lane, idx) => {
      const prefix = "L" + (idx + 1);
      const jacks: string[] = [];
      for (let j = 1; j <= lane.inputs; j++) {
        const key = prefix + "In" + j;
        const lbl = lane.inputs > 1 ? `${lane.name} ${j}` : lane.name;
        jacks.push(helpers.jack(n, "inputs", key, sig.inputs[key], lbl));
      }
      return `<div class="compIoGroup">${jacks.join("")}</div>`;
    })
    .join("");
}

function renderCollapsedOutputs(compOut: ModuleNode | undefined, helpers: CardHelpers): string {
  if (!compOut) return "";
  const lanes = normalizeBusLanes(compOut.lanes, "compout");
  const sig = signature(compOut, types[compOut.t]);
  return lanes
    .map((lane, idx) => {
      const prefix = "L" + (idx + 1);
      const mono = helpers.jack(
        compOut,
        "outputs",
        prefix + "Out",
        sig.outputs[prefix + "Out"],
        lane.name
      );
      const pair = helpers.jack(
        compOut,
        "outputs",
        prefix + "Pair",
        sig.outputs[prefix + "Pair"],
        "St"
      );
      return `<div class="compIoGroup">${mono}${pair}</div>`;
    })
    .join("");
}

function renderMiniCompCard(
  n: ModuleNode,
  d: ModuleDefinition,
  compOut: ModuleNode | undefined,
  sig: ModuleDefinition,
  helpers: CardHelpers
): string {
  const mini = helpers.miniBtn(n, d);
  const ins = Object.entries(sig.inputs)
    .map(([k, pv]) => helpers.jack(n, "inputs", k, pv))
    .join("");
  const outSig = compOut ? signature(compOut, types[compOut.t]) : null;
  const outs =
    compOut && outSig
      ? Object.entries(outSig.outputs)
          .map(([k, pv]) => helpers.jack(compOut, "outputs", k, pv))
          .join("")
      : "";
  return (
    `<article data-id="${n.id}" class="module narrow compCard" style="--c:${d.color}">` +
    `${mini}<div class="jacks">${ins}${outs}</div></article>`
  );
}

export function renderCompCard(
  n: ModuleNode,
  d: ModuleDefinition,
  helpers: CardHelpers,
  subtitleHtml = ""
): string {
  const graph = graphForId(n.id);
  const compOut = findCompOut(graph, n.id);
  const members = compMembers(graph, n.id);
  const sig = signature(n, types[n.t]);
  if (n.mini) return renderMiniCompCard(n, d, compOut, sig, helpers);
  const lanes = normalizeBusLanes(n.lanes, "compin");
  const selected = studioState.sel.includes(n.id) ? "selected" : "";
  const remove = btn("remove:" + n.id, "", "trash", "ghost removeModule", "Delete " + cname(n.id));
  const chips = members
    .slice(0, 6)
    .map((m) => `<span class="compChip">${esc(m.desc || types[m.t]?.name || m.t)}</span>`)
    .join("");
  const extra = members.length > 6 ? `<span class="compChip">+${members.length - 6}</span>` : "";
  const plural = members.length === 1 ? "" : "s";
  const countText = members.length === 0 ? "Empty group" : `${members.length} module${plural}`;
  return (
    `<article data-id="${n.id}" class="module compCard ${selected}" style="--c:${d.color}">` +
    `<div class="title" data-move-module>` +
    `${icon("compin")}<span class="modName" data-hint="${esc(d.name)}">${esc(moduleTitle(n, d.name))}</span>` +
    `<div class="grow"></div>` +
    `${btn("compOpen:" + n.id, "Open", "expand", "soft", "Open 2D component view")}` +
    `${helpers.optionsBtn(n)}${remove}${helpers.miniBtn(n, d)}</div>` +
    `${subtitleHtml}` +
    `<div class="compBody">` +
    `<div class="compIoCol compInCol">${renderCollapsedInputs(n, sig, lanes, helpers)}</div>` +
    `<div class="compSummary">` +
    `<small class="compCount">${countText}</small>` +
    `<div class="compChips">${chips}${extra}</div>` +
    `${btn("compOpen:" + n.id, "Open 2D View", "expand", "ghost compOpenBtn", "Edit modules inside this 2D component")}` +
    `</div>` +
    `<div class="compIoCol compOutCol">${renderCollapsedOutputs(compOut, helpers)}</div>` +
    `</div></article>`
  );
}

function renderRailLane(
  railNode: ModuleNode,
  sig: ModuleDefinition,
  lane: BusLane,
  idx: number,
  laneCount: number,
  side: "in" | "out",
  helpers: CompRailHelpers
): string {
  const prefix = "L" + (idx + 1);
  const decBtn =
    lane.inputs > 1
      ? btn(`busInDec:${railNode.id}:${idx}`, "−", "", "ghost busStep", "Remove summed input")
      : "";
  const incBtn =
    lane.inputs < MAX_BUS_INPUTS
      ? btn(`busInInc:${railNode.id}:${idx}`, "+", "", "ghost busStep", "Add summed input")
      : "";
  const rmBtn =
    laneCount > 1
      ? btn(`busLaneRm:${railNode.id}:${idx}`, "×", "", "ghost busStep", "Remove lane")
      : "";
  let jacksHtml = "";
  if (side === "in") {
    const outMono = helpers.jack(
      railNode,
      "outputs",
      prefix + "Out",
      sig.outputs[prefix + "Out"],
      "Out"
    );
    const outPair = helpers.jack(
      railNode,
      "outputs",
      prefix + "Pair",
      sig.outputs[prefix + "Pair"],
      "St"
    );
    jacksHtml = `<div class="compRailJacks">${outMono}${outPair}</div>`;
  } else {
    const ins: string[] = [];
    for (let j = 1; j <= lane.inputs; j++) {
      const key = prefix + "In" + j;
      ins.push(helpers.jack(railNode, "inputs", key, sig.inputs[key], "In " + j));
    }
    jacksHtml = `<div class="compRailJacks">${ins.join("")}</div>`;
  }
  const curKind = lane.kind ?? "audio";
  const kindOpts = BUS_LANE_KINDS.map(
    (k) => `<option value="${k}"${k === curKind ? " selected" : ""}>${k}</option>`
  ).join("");
  return (
    `<div class="compRailLane" data-bus-lane="${idx}">` +
    `<div class="compRailLaneHead">` +
    `<input class="busLaneName" maxlength="24" data-bus-name="${railNode.id}:${idx}" ` +
    `aria-label="Lane ${idx + 1} name" value="${esc(lane.name)}">` +
    `<select class="compKindSelect" data-bus-kind="${railNode.id}:${idx}" aria-label="Lane ${idx + 1} signal type">${kindOpts}</select>` +
    `<span class="busInControls">${decBtn}<small>${lane.inputs}</small>${incBtn}${rmBtn}</span>` +
    `</div>` +
    `<div class="compRailLaneBody">${helpers.knob(railNode, prefix + "Level")}${jacksHtml}</div>` +
    `</div>`
  );
}

function renderRail(
  railNode: ModuleNode | undefined,
  side: "in" | "out",
  helpers: CompRailHelpers
): string {
  if (!railNode) return "";
  const lanes = normalizeBusLanes(railNode.lanes, railNode.t);
  const sig = signature(railNode, types[railNode.t]);
  const title = side === "in" ? "Inputs" : "Outputs";
  const addLabel = side === "in" ? "In" : "Out";
  const addBtn =
    lanes.length < MAX_BUS_LANES
      ? btn("busLaneAdd:" + railNode.id, addLabel, "add", "soft", `Add ${title.toLowerCase()} lane`)
      : "";
  const items = lanes
    .map((lane, idx) => renderRailLane(railNode, sig, lane, idx, lanes.length, side, helpers))
    .join("");
  return (
    `<aside class="compRail ${side === "in" ? "compInRail" : "compOutRail"}" data-id="${railNode.id}">` +
    `<div class="compRailHead"><strong>${title}</strong>${addBtn}</div>` +
    `<div class="compRailList">${items}</div></aside>`
  );
}

const FIXED_TYPES = new Set([
  "strips",
  "summer",
  "kit",
  "sendin",
  "sendout",
  "instout",
  "fxin",
  "fxout",
  "compin",
  "compout",
]);

function pullCandidates(graph: Patch, compIn: ModuleNode): ModuleNode[] {
  const sec = compIn.section || "main";
  return graph.nodes.filter(
    (m) => !FIXED_TYPES.has(m.t) && (m.section || "main") === sec && !m.comp && m.id !== compIn.id
  );
}

export function renderCompSubRack(
  compIn: ModuleNode,
  graph: Patch,
  renderCard: (n: ModuleNode) => string,
  helpers: CompRailHelpers
): string {
  const compOut = findCompOut(graph, compIn.id);
  const members = compMembers(graph, compIn.id);
  const candidates = pullCandidates(graph, compIn);
  const pullOptions = candidates
    .map(
      (m) =>
        `<option value="${esc(m.id)}">${esc(cname(m.id))}${m.desc ? " · " + esc(m.desc) : ""}</option>`
    )
    .join("");
  const pullSelect = candidates.length
    ? `<select class="compPull" data-comp-pull="${compIn.id}" aria-label="Move module into component">` +
      `<option value="">Move module in…</option>${pullOptions}</select>`
    : "";
  const sectionKey = compIn.section || "main";
  const gridContent = members.length
    ? members.map(renderCard).join("")
    : `<div class="compEmpty">Add a module or move existing modules in, then patch from Inputs to Outputs.</div>`;
  return (
    `<section class="compWorkspace" data-comp-open="${compIn.id}">` +
    `<div class="compBar">` +
    `${btn("compClose", "Back to rack", "left", "soft", "Return to parent rack (Esc)")}` +
    `${icon("compin")}` +
    `<input class="compTitleInput" maxlength="40" data-comp-title="${compIn.id}" ` +
    `aria-label="Component label" placeholder="Component label…" ` +
    `value="${esc(compIn.desc || "")}">` +
    `<div class="grow"></div>` +
    `${pullSelect}` +
    `${btn("cables", "", "cable", studioState.wire ? "lit" : "ghost", studioState.wire ? "Hide cables" : "Show cables")}` +
    `${btn("add:" + sectionKey, "Module", "add", "soft", "Add module inside component")}` +
    `</div>` +
    `<div class="compStage">` +
    `${renderRail(compIn, "in", helpers)}` +
    `<div class="compGrid modules" data-row="${sectionKey}">${gridContent}</div>` +
    `${renderRail(compOut, "out", helpers)}` +
    `</div></section>`
  );
}

export function bindCompInputs(root: HTMLElement): void {
  const titleInput = root.querySelector<HTMLInputElement>("[data-comp-title]");
  if (titleInput) {
    const compId = titleInput.dataset.compTitle!;
    let recorded = false;
    titleInput.oninput = (ev) => {
      ev.stopPropagation();
      const target = node(compId);
      if (!target) return;
      if (!recorded) {
        checkpoint();
        recorded = true;
      }
      const next = titleInput.value.trim().slice(0, 40);
      if (next) target.desc = next;
      else delete target.desc;
      sync();
    };
  }
  const pullSelect = root.querySelector<HTMLSelectElement>("[data-comp-pull]");
  if (pullSelect) {
    const compId = pullSelect.dataset.compPull!;
    pullSelect.onchange = (ev) => {
      ev.stopPropagation();
      const targetId = pullSelect.value;
      if (!targetId) return;
      const target = node(targetId);
      if (!target) return;
      update(() => {
        target.comp = compId;
      });
    };
  }
  for (const sel of root.querySelectorAll<HTMLSelectElement>("[data-bus-kind]")) {
    const [id, rawIdx] = sel.dataset.busKind!.split(":");
    const idx = Number(rawIdx);
    sel.onchange = (ev) => {
      ev.stopPropagation();
      const target = node(id);
      if (!target) return;
      const lanes = normalizeBusLanes(target.lanes, target.t);
      if (!lanes[idx]) return;
      update(() => {
        lanes[idx].kind = sel.value as BusLaneKind;
        target.lanes = lanes;
      });
    };
  }
}

function handleCompOpen({ key }: Command): void {
  if (!node(key)) return;
  studioState.openComp = key;
  draw();
}

function handleCompClose(): void {
  studioState.openComp = null;
  draw();
}

function handleCompEject({ key }: Command): void {
  const target = node(key);
  if (!target?.comp) return;
  update(() => {
    delete target.comp;
  });
}

export const compCommands = {
  compOpen: handleCompOpen,
  compClose: handleCompClose,
  compEject: handleCompEject,
};
