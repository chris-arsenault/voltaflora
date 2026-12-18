import { studioState } from "./state";
import { rack } from "./rack";
import { paint } from "./animation";
import { toast, modal, btn, $, dlg } from "./dom";
import { update, snapshot, restore } from "./history";
import { uid, subset, insert, fileDesk } from "./files";
import { shareCurrentProject } from "./shareLink";
import { active, consoleRack, graphForId, node } from "./selection";
import { draw } from "./draw";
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
  fileDesk("open");
}

function handleHelp() {
  modal(
    "Playing Voltaflora",
    "<p>Use Files to open, save or export. Choose Patch for the sound, Sequence for music and timing, or Notes and Drums for a single row. Load project replaces both sound banks and music. Agent text lets you edit the description or open the plain-text guide for another agent.</p><p>Press Space to start or pause. Open Piano roll in Note input or choose Sequence. Click a note to select it or empty space to write. Shift-click removes a note or drum hit. Ctrl/⌘-click toggles individual notes. Shift-drag from empty space to select a group. Drag to move a note or draw a length. Right-drag a note up or down for velocity. Pull its right edge to a different key to slide. Use Slide to draw from inside a note or click it to clear its slide.</p><p>Swing in the transport shifts offbeats across the sequence. Use Drums to tap a sound, paint steps and shape velocity or chance underneath. Click a hit to select it. Shift-drag to erase a run. Right-drag a hit vertically to change the active Velocity, Chance, Ratchets or Nudge value. Click either row in the pattern strip to open that bar. Matching numbers on one row share that pattern. Set a number with the arrows or type it. Shift-click a cell or choose × to clear it. Empty trailing bars shrink automatically. Click a bar number to remove that bar from both rows. Duplicate makes an independent copy in the selected cell. Loop bar repeats both rows of the selected bar. Select another bar to move the loop. Turn it off to restore the previous range. Switch between Single bar and the full roll without changing the loop. Drag the loop strip or its ends and double-click it to reset. Click piano keys to preview the current patch. Scratchpad lets you audition a different bar without changing the loop.</p><p>Sequence → Automation follows the same bars as the piano roll. Choose a target or right-click a knob and choose Automate. Drag the ruler to select bars, or hold Shift to snap a shorter range. Repeat links copies through the end. Detach makes one copy independent. Ctrl+D duplicates into the next range. Arm a lane to record its rack control during playback. Scratchpad has its own automation.</p><p>Drag an output to an input or a knob. Hover a knob or output to reveal modulation routes. Drag the colored arc to change depth. Right-click it to edit the curve. Hover a cable to trace it and see the live signal. Right-click the cable or a connected input to map modulation, branch or disconnect. Add an Oscilloscope module from Analysis to monitor a signal. Clicking a cable pins the same controls. A striped ribbon groups matching note signals. Click to separate them, press Esc to regroup, or right-click to choose a signal. Drag a connected input to move its plug. Drag a cable to move its nearest end. Escape cancels. To insert a processor, drag its title onto a cable or choose Insert module in the cable menu. Use the power icon to hear the dry signal. A solid cable carries voices, a dashed cable carries a shared signal.</p><p>Add a send and turn up its knob on Instrument or Drums. Both feed one shared effect after volume and pan. Return controls the combined wet sound. Sends start silent. The first effect starts fully wet. Sync delay uses separate left and right note lengths. A dot means dotted, T means triplet. Patch the last processor into OUT. Each send connects to its matching return automatically. Compatible effects insert before OUT on a single path. Branched paths stay manual. Click a mixer source to jump to its rack. Faders run from silence to +6 dB. Double-click for unity. Mono pan is equal power (−3 dB center). Stereo pan preserves both sides at center and folds them together at the extremes. Pads feed the kit bus, which passes audio directly to Drums when empty. The mixer sums voices automatically. Its output always goes to the speakers.</p><p>Fold a section to hide its wiring. The minus button on a module leaves its sockets in place. Both actions leave the sound unchanged.</p>"
  );
}
export const projectCommands = {
  group: handleGroup,
  saveGroup: handleSaveGroup,
  cancel: handleCancel,
  insert: handleInsert,
  undo: handleUndo,
  redo: handleUndo,
  files: handleFiles,
  share: () => {
    void shareCurrentProject();
  },
  help: handleHelp,
};
