import { make, types } from "../modules/modules";
import { newNames, insert, subset } from "./files";
import { studioState } from "./state";
import { update } from "./history";
import { insertEffect, bridgeEffect } from "../library/sketch";
import { active, consoleRack, graphForId, cname, node, nice } from "./selection";
import { lockDefaults } from "../documents/validation";
import { $, pad, modal, icon, esc, btn, dlg, toast } from "./dom";
import { openScope } from "./moduleCard";
import { rackCardCommands } from "./rackCards";
import { compCommands, compMembers, findCompOut } from "./compCard";
import { muxNodeToShared } from "./voiceMux";
import type { Mapping, Lane, ModuleNode, Patch } from "../engine/model";
import type { Command } from "./installActions";

function addInsideOpenComp(n: ModuleNode, openComp: ModuleNode) {
  const target = graphForId(openComp.id);
  if (openComp.section) n.section = openComp.section;
  n.comp = openComp.id;
  update(() => {
    target.nodes.push(n);
    lockDefaults(target, n);
  });
}

function addTopLevelNode(n: ModuleNode, key: string) {
  const target = studioState.addTo === "main" ? active() : consoleRack();
  if (studioState.addTo !== "main") n.section = studioState.addTo;
  const out = key === "compin" ? make("compout", newNames(target, n.section)("compout")) : null;
  if (out) {
    out.comp = n.id;
    if (n.section) out.section = n.section;
  }
  update(() => {
    if (!out) insertEffect(target, n);
    target.nodes.push(n);
    lockDefaults(target, n);
    if (out) {
      target.nodes.push(out);
      lockDefaults(target, out);
    }
  });
}

function handleNew({ key }: Command) {
  const target = studioState.addTo === "main" ? active() : consoleRack();
  const section = studioState.addTo === "main" ? undefined : studioState.addTo;
  const n = make(key, newNames(target, section)(key));
  const openComp = studioState.openComp ? node(studioState.openComp) : null;
  if (openComp?.t === "compin" && key !== "compin") addInsideOpenComp(n, openComp);
  else addTopLevelNode(n, key);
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
  const ids =
    n.t === "compin"
      ? [
          key,
          ...(findCompOut(target, key) ? [findCompOut(target, key)!.id] : []),
          ...compMembers(target, key).map((m) => m.id),
        ]
      : [key];
  update(() => insert(subset(ids, target), n.section, target));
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

function clearGeneratorRefs(rack: Patch, belongs: (port: string) => boolean) {
  for (const gen of [rack.generator, ...(rack.generators || [])])
    for (const [channel, src] of Object.entries<string>(gen || {}))
      if (belongs(src)) delete gen[channel];
}

function detachDeletedReferences(
  rack: Patch,
  left: ModuleNode[],
  key: string,
  targetNode: ModuleNode | undefined,
  dropIds: Set<string>
) {
  const belongs = (port: string) => dropIds.has(port.split(".")[0]);
  clearGeneratorRefs(rack, belongs);
  if (targetNode?.t === "compin") {
    for (const m of left) if (m.comp === key) delete m.comp;
    if (studioState.openComp === key) studioState.openComp = null;
  }
  rack.nodes = left;
  studioState.sel = studioState.sel.filter((id) => !dropIds.has(id));
  if (rack.locks) rack.locks = rack.locks.filter((x: string) => !belongs(x));
  rack.lanes = rack.lanes.map((ls: Lane[]) => ls.filter((l: Lane) => !belongs(l.dest)));
}

function handleDeleteModule({ key, action }: Command) {
  const rack = graphForId(key);
  const targetNode = node(key);
  const pairedOut =
    action === "deleteModule" && targetNode?.t === "compin" ? findCompOut(rack, key) : undefined;
  const dropIds = new Set<string>(pairedOut ? [key, pairedOut.id] : [key]);
  update(() => {
    const left = rack.nodes.filter((n: ModuleNode) => !dropIds.has(n.id)),
      v = subset(
        left.map((n: ModuleNode) => n.id),
        rack
      );
    const bridge = action === "deleteModule" && bridgeEffect(rack, targetNode);
    if (bridge) v.wires.push([bridge[0], bridge[1]]);
    rack.wires = v.wires;
    rack.mods = v.mods;
    if (action === "deleteModule") detachDeletedReferences(rack, left, key, targetNode, dropIds);
  });
}
function handleMuxToShared({ key }: Command) {
  const rack = graphForId(key);
  try {
    const { inserted, nextGraph } = muxNodeToShared(rack, key, newNames(rack, node(key).section));
    update(() => {
      rack.nodes = nextGraph.nodes;
      rack.wires = nextGraph.wires;
      rack.mods = nextGraph.mods;
      for (const red of inserted) lockDefaults(rack, red);
    });
    openScope(key);
    const names = inserted.map((r) => types[r.t]?.name || r.t).join(", ");
    toast(
      names
        ? `Inserted ${names} and switched ${cname(key)} to Shared.`
        : `Switched ${cname(key)} to Shared.`
    );
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const errEl = $("#scopeError");
    if (errEl) errEl.textContent = msg;
    else toast(msg);
  }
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
  muxToShared: handleMuxToShared,
  ...rackCardCommands,
  ...compCommands,
};
