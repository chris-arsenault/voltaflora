import type { Lane, Mapping, ModuleDefinition, ModuleNode, Patch } from "../engine/model";
import { MIX_SLOTS } from "../modules/modules";
import { visibleMixSlots } from "../modules/patchUtilities";
import { btn, esc, icon } from "./dom";
import { compEjectButton } from "./compCard";
import { controlHelp } from "./faders";
import type { CardHelpers } from "./rackCards";
import { cname, graphForId, nice } from "./selection";
import { studioState } from "./state";

export { visibleMixSlots };

function renderMixStrip(
  n: ModuleNode,
  slot: string,
  sigIn: unknown,
  graph: Patch,
  helpers: CardHelpers
): string {
  const id = `${n.id}.${slot}`;
  const x = Number.isFinite(n.p[slot]) ? n.p[slot] : 0.5;
  const pct = Math.round(x * 100) + "%";
  const routes = graph.mods.filter((m: Mapping) => m.dest === id).length;
  const laneOn = graph.lanes[studioState.mode]?.some((l: Lane) => l.dest === id && l.on);
  const linked = routes > 0 || Boolean(laneOn);
  const wired = graph.wires.some(([, dst]) => dst === id);

  const routeBadge = routes ? ` <em>${routes}</em>` : "";
  const followEl = linked ? `<i data-follow="${id}"></i>` : "";

  return (
    `<div class="mixStrip${wired ? " activeCh" : ""}">` +
    `<div class="mixStripBody">` +
    `<div class="control fader mixFader${linked ? " linked" : ""}" data-knob="${id}" ` +
    `tabindex="0" role="slider" aria-label="${esc(nice(id))}" aria-orientation="vertical" ` +
    `aria-valuemin="0" aria-valuemax="100" aria-valuenow="${(100 * x).toFixed(3)}" aria-valuetext="${pct}" ` +
    `${controlHelp(nice(id), true)}>` +
    `<span data-config="${id}">${slot}${routeBadge}</span>` +
    `<div class="throw"><div class="slot"><div class="cap" style="bottom:${100 * x}%"></div>` +
    `${followEl}</div></div>` +
    `<b>${pct}</b></div>` +
    `<div class="peakBar mixMeter" title="${slot} level" data-signal="${n.id}:${slot}"><i></i></div>` +
    `</div>` +
    `<div class="mixStripJack">${helpers.jack(n, "inputs", slot, sigIn, slot)}</div>` +
    `</div>`
  );
}

export function renderMixCard(
  n: ModuleNode,
  d: ModuleDefinition,
  helpers: CardHelpers,
  subtitleHtml = ""
): string {
  const graph = graphForId(n.id);
  const mini = helpers.miniBtn(n, d);
  const slots = visibleMixSlots(n, graph);
  if (n.mini) {
    const inJacks = slots.map((s) => helpers.jack(n, "inputs", s, d.inputs[s], s)).join("");
    const outJack = helpers.jack(n, "outputs", "Out", d.outputs.Out, "Out");
    return (
      `<article data-id="${n.id}" class="module narrow" style="--c:${d.color}">` +
      `${mini}<div class="jacks">${inJacks}${outJack}</div></article>`
    );
  }
  const selected = studioState.sel.includes(n.id) ? " selected" : "";
  const strips = slots.map((s) => renderMixStrip(n, s, d.inputs[s], graph, helpers)).join("");
  const outJack = helpers.jack(n, "outputs", "Out", d.outputs.Out, "Out");
  const countTag = `${slots.length}/${MIX_SLOTS.length}`;

  return (
    `<article data-id="${n.id}" class="module mixCard${selected}" style="--c:${d.color}">` +
    `<div class="title" data-move-module>` +
    `${icon(n.t)}<span class="modName" data-hint="${esc(d.name)}">${esc(d.name)}</span>` +
    `<small class="mixCount">${countTag}</small>` +
    `${compEjectButton(n)}` +
    `${helpers.optionsBtn(n)}` +
    `${btn("remove:" + n.id, "", "trash", "ghost removeModule", "Delete " + cname(n.id))}` +
    `${mini}</div>` +
    `${subtitleHtml}` +
    `<div class="mixBody">` +
    `<div class="mixStrips">${strips}</div>` +
    `<div class="mixOutCol">` +
    `<span class="mixOutLbl">Sum</span>` +
    `<div class="peakBar mixMeter mixOutMeter" title="Sum output level" data-signal="${n.id}:Out"><i></i></div>` +
    `${outJack}` +
    `</div>` +
    `</div></article>`
  );
}
