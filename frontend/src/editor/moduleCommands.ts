import { make } from "../modules/modules";
import { uid, insert, subset } from "./files";
import { studioState } from "./state";
import { update } from "./history";
import { insertEffect, bridgeEffect } from "../library/sketch";
import { active, cname, node, nice } from "./selection";
import { lockDefaults } from "../documents/validation";
import { $, pad, modal, icon, esc, btn, dlg } from "./dom";
import { openScope } from "./moduleCard";
import type { Mapping, Lane, ModuleNode } from "../engine/model";
import type { Command } from "./installActions";
function handleNew({ key }: Command) {
  const n = make(key, uid(key));
  if (studioState.addTo !== "main") n.section = studioState.addTo;
  update(() => {
    insertEffect(active(), n);
    active().nodes.push(n);
    lockDefaults(active(), n);
  });
  $('[data-id="' + n.id + '"]')?.scrollIntoView({ block: "nearest" });
}

function handleEdit({ key }: Command) {
  openScope(key);
}

function handleExpand({ key, action }: Command) {
  update(() =>
    active()
      .nodes.filter((n: ModuleNode) => n.bundle === key)
      .forEach((n: ModuleNode) => (n.closed = action === "collapse"))
  );
}

function handleDup({ key }: Command) {
  update(() => insert(subset([key])));
}

function handleRemove({ key }: Command) {
  const rack = active(),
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
  const padLocation =
    studioState.focusPad === "sum"
      ? "Drum bus"
      : "Pad " + pad(Number(studioState.focusPad) + 1) + " · " + rack.name;
  const where = rack === studioState.g ? "Main instrument" : padLocation;
  const bridge = bridgeEffect(rack, node(key));
  modal(
    "Delete " + name + "?",
    `<div class="deleteTarget">${icon(node(key).t)}<strong>${esc(name)}</strong><span>${esc(where)}</span></div>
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
  update(() => {
    const left = active().nodes.filter((n: ModuleNode) => n.id !== key),
      v = subset(left.map((n: ModuleNode) => n.id));
    const bridge = action === "deleteModule" && bridgeEffect(active(), node(key));
    if (bridge) v.wires.push(bridge);
    active().wires = v.wires;
    active().mods = v.mods;
    if (action === "deleteModule") {
      for (const gen of [active().generator, ...(active().generators || [])])
        for (const [channel, src] of Object.entries<string>(gen || {}))
          if (src.startsWith(key + ".")) delete gen[channel];
      active().nodes = left;
      studioState.sel = studioState.sel.filter((id) => id !== key);
      if (active().locks)
        active().locks = active().locks.filter((x: string) => !x.startsWith(key + "."));
      active().lanes = active().lanes.map((ls: Lane[]) =>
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
};
