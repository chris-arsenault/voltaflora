import { studioState } from "./state";
import { rack } from "./rack";
import { paint } from "./animation";
import { toast, modal, btn, $, dlg } from "./dom";
import { update, snapshot, restore } from "./history";
import { uid, subset, insert } from "./files";
import {
  openImportSheet,
  openMarketDrawer,
  openPinVersionModal,
} from "../seedbank/seedbankBridge";
import { shareCurrentProject } from "./shareLink";
import { active, consoleRack, graphForId, node } from "./selection";
import { draw } from "./draw";
import { openHelp } from "../help/helpStore";
import { startSignIn, startSignOut } from "../catalog/auth";
import type { Command } from "./installActions";
function handleGroup() {
  if (!studioState.group) {
    studioState.group = true;
    studioState.sel = [];
    rack();
    paint();
    toast("Select modules, then save the group.");
  } else if (studioState.sel.length)
    modal(
      "Selected modules",
      '<input maxlength="32" id="name" value="My group"> ' +
        btn("saveGroup", "Save group", "", "primary") +
        "<p>Reuse the selected modules, internal cables and modulation via Add module. The panel exposes each module’s first control. Open it to edit the full graph.</p>"
    );
  else toast("Choose at least one module");
}

function handleSaveGroup() {
  const name = $("#name").value.trim();
  if (!name) return;
  dlg.close();
  update(() => {
    const bundle = uid("group");
    const target = studioState.sel.length ? graphForId(studioState.sel[0]) : active();
    target.groups ??= [];
    target.groups.push({ name, ...structuredClone(subset(studioState.sel, target)) });
    for (const id of studioState.sel) {
      const n = node(id);
      n.bundle = bundle;
      n.bundleName = name;
      n.closed = true;
    }
  });
  studioState.group = false;
  studioState.sel = [];
  draw();
}

function handleCancel() {
  studioState.group = false;
  studioState.sel = [];
  rack();
  paint();
}

function handleInsert({ index }: Command) {
  const target = studioState.addTo === "main" ? active() : consoleRack();
  update(() =>
    insert(active().groups[index], studioState.addTo === "main" ? "" : studioState.addTo, target)
  );
}

function handleUndo({ action }: Command) {
  const h = action === "undo" ? studioState.undo : studioState.redo;
  if (h.length) {
    (h === studioState.undo ? studioState.redo : studioState.undo).push(snapshot());
    restore(h.pop());
    studioState.phases = {};
    studioState.chosen = "";
    studioState.sel = [];
    draw();
  }
}

function handleFiles() {
  openMarketDrawer({ tab: "studio" });
}

function handlePinVersion() {
  openPinVersionModal();
}

function handleImport() {
  openImportSheet();
}

function handleHelp() {
  openHelp();
}
export const projectCommands = {
  group: handleGroup,
  saveGroup: handleSaveGroup,
  cancel: handleCancel,
  insert: handleInsert,
  undo: handleUndo,
  redo: handleUndo,
  files: handleFiles,
  pinVersion: handlePinVersion,
  importDoc: handleImport,
  share: () => {
    void shareCurrentProject();
  },
  signIn: () => {
    void startSignIn();
  },
  signOut: () => {
    void startSignOut();
  },
  help: handleHelp,
};
