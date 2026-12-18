import { studioState } from "./state";
import { draw } from "./draw";
import { consoleRack, selectRack, folded, node } from "./selection";
import { $, toast } from "./dom";
import { rack } from "./rack";
import { paint } from "./animation";
import { update } from "./history";
import { reconnect, addSend, removeChannel, addChannel } from "../library/sketch";
import { newSend, applyInsertion } from "./patchActions";
import { library } from "./files";
import type { Command } from "./installActions";
function handleCables() {
  studioState.wire = !studioState.wire;
  draw();
}

function handleVariations() {
  if (studioState.focusPad !== null) selectRack(null);
  $("#tracks")?.classList.toggle("revealed");
}

function handleFold({ key }: Command) {
  studioState.chosen = "";
  if (folded.has(key)) folded.delete(key);
  else folded.add(key);
  rack();
  paint();
}

function handleMini({ key }: Command) {
  node(key).mini = !node(key).mini;
  studioState.chosen = "";
  rack();
  paint();
}

function handleRelink({ key }: Command) {
  update(() => reconnect(consoleRack(), key));
}

function handleSend() {
  newSend();
}

function handleMakeSend({ key }: Command) {
  let bus;
  if (
    update(() => {
      folded.delete("sends");
      folded.delete("mix");
      bus = addSend(consoleRack(), 0, key);
      folded.delete(bus);
    })
  ) {
    $('[data-zone="' + bus + '"]').scrollIntoView({ block: "nearest" });
    toast("Turn up Send " + bus + " on Instrument or Drums");
  }
}

function handleRmsend({ key }: Command) {
  studioState.chosen = "";
  studioState.group = false;
  studioState.sel = [];
  update(() => removeChannel(consoleRack(), key));
}

function handleChannel() {
  folded.delete("mix");
  update(() => addChannel(consoleRack()));
}

function handleAdd({ key }: Command) {
  studioState.addTo = key || "main";
  folded.delete(studioState.addTo);
  library();
}

function handleSplice({ key }: Command) {
  applyInsertion(studioState.insertionChoices?.[key]);
  studioState.insertionChoices = null;
}

function handleBypass({ key }: Command) {
  update(() => {
    const n = node(key);
    if (n.bypass) delete n.bypass;
    else n.bypass = true;
  });
}
export const mixCommands = {
  cables: handleCables,
  variations: handleVariations,
  fold: handleFold,
  mini: handleMini,
  relink: handleRelink,
  send: handleSend,
  makeSend: handleMakeSend,
  rmsend: handleRmsend,
  rmchannel: handleRmsend,
  channel: handleChannel,
  add: handleAdd,
  splice: handleSplice,
  bypass: handleBypass,
};
