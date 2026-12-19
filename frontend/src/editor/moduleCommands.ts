import { make } from "../modules/modules";
import { uid, insert, subset } from "./files";
import { studioState } from "./state";
import { update } from "./history";
import { insertEffect, bridgeEffect } from "../library/sketch";
import { active, consoleRack, graphForId, cname, node, nice } from "./selection";
import { lockDefaults } from "../documents/validation";
import { $, pad, modal, icon, esc, btn, dlg } from "./dom";
import { openScope } from "./moduleCard";
import { rackCardCommands } from "./rackCards";
import type { Mapping, Lane, ModuleNode, Patch } from "../engine/model";
import type { Command } from "./installActions";

function handleNew({ key }: Command) {
  const n = make(key, uid(key));
  const target = studioState.addTo === "main" ? active() : consoleRack();
  if (studioState.addTo !== "main") n.section = studioState.addTo;
  update(() => {
    insertEffect(target, n);
    target.nodes.push(n);
    lockDefaults(target, n);
  });
  $('[data-id="' + n.id + '"]')?.scrollIntoView({ block: "nearest" });
}

function handleEdit({ key }: Command) {
  openScope(key);
}

function graphForBundle(bundleKey: string): Patch {
  const cur = active();
  if (cur.nodes.some((n: ModuleNode) => n.bundle === bundleKey)) return cur;
  return consoleRack();
}

function handleExpand({ key, action }: Command) {
  const target = graphForBundle(key);
  update(() =>
    target.nodes
      .filter((n: ModuleNode) => n.bundle === key)
      .forEach((n: ModuleNode) => (n.closed = action === "collapse"))
  );
}

function handleDup({ key }: Command) {
  const target = graphForId(key);
  const n = node(key);
  update(() => insert(subset([key], target), n.section, target));
}

function rackLocationLabel(rack: Patch, n: ModuleNode): string {
  if (n.section) return "Send " + n.section;
  if (studioState.focusPad === null) return rack.name || "Instrument";
  if (studioState.focusPad === "sum") return "Drum bus";
  return "Pad " + pad(Number(studioState.focusPad) + 1) + " · " + rack.name;
}

function handleRemove({ key }: Command) {
  const rack = graphForId(key),
    targetNode = node(key),
    belongs = (x?: string) => x?.startsWith(key + ".");
  const counts = [
    ["cable", rack.wires.filter((edge: [string, string]) => edge.some(belongs)).length],
    [
      "modulation route",
      rack.mods.filter((m: Mapping) => belongs(m.src) || belongs(m.dest) || belongs(m.via)).length,
    ],
    ["automation lane", rack.lanes.flat().filter((l: Lane) => belongs(l.dest)).length],
  ];
  const name = cname(key);
  const where = rackLocationLabel(rack, targetNode);
  const bridge = bridgeEffect(rack, targetNode);
  modal(
    "Delete " + name + "?",
    `<div class="deleteTarget">${icon(targetNode.t)}<strong>${esc(name)}</strong><span>${esc(where)}</span></div>
    <p>${bridge ? "Reconnect " + esc(nice(bridge[0])) + " → " + esc(nice(bridge[1])) + ". " : ""}${
      counts.some(([, v]) => v)
        ? "This affects " +
          counts
            .filter(([, v]) => v)
            .map(([t, v]) => v + " " + t + (v === 1 ? "" : "s"))
            .join(", ") +
          ". "
        : ""
    }You can undo this change.</p>
    <div class="row"><div class="grow"></div>${btn("close", "Cancel")}${btn("deleteModule:" + key, "Delete module", "trash", "danger")}</div>`
  );
  dlg.classList.add("deleteDesk");
  dlg.querySelector(".row [data-do=close]").focus();
}

function handleDeleteModule({ key, action }: Command) {
  const rack = graphForId(key);
  update(() => {
    const left = rack.nodes.filter((n: ModuleNode) => n.id !== key),
      v = subset(
        left.map((n: ModuleNode) => n.id),
        rack
      );
    const bridge = action === "deleteModule" && bridgeEffect(rack, node(key));
    if (bridge) v.wires.push([bridge[0], bridge[1]]);
    rack.wires = v.wires;
    rack.mods = v.mods;
    if (action === "deleteModule") {
      for (const gen of [rack.generator, ...(rack.generators || [])])
        for (const [channel, src] of Object.entries<string>(gen || {}))
          if (src.startsWith(key + ".")) delete gen[channel];
      rack.nodes = left;
      studioState.sel = studioState.sel.filter((id) => id !== key);
      if (rack.locks) rack.locks = rack.locks.filter((x: string) => !x.startsWith(key + "."));
      rack.lanes = rack.lanes.map((ls: Lane[]) =>
        ls.filter((l: Lane) => !l.dest.startsWith(key + "."))
      );
    }
  });
}
export const moduleCommands = {
  new: handleNew,
  edit: handleEdit,
  expand: handleExpand,
  collapse: handleExpand,
  dup: handleDup,
  remove: handleRemove,
  deleteModule: handleDeleteModule,
  unplug: handleDeleteModule,
  ...rackCardCommands,
};
