import { fileDesk } from "./files";
import { selectRack, folded } from "./selection";
import { studioState } from "./state";
import { renderPad } from "./deskController";
import { update } from "./history";
import { rack } from "./rack";
import { paint } from "./animation";
import { $, pad } from "./dom";
import { draw } from "./draw";
import { confirmLoad } from "../components/loadConfirm";
import { hasLocalMix } from "../library/sketch";
import type { Command } from "./installActions";
function handleLoadMain() {
  fileDesk("open", "patch", null, true);
}

function handleLoadPad({ index }: Command) {
  fileDesk("open", "patch", index, true);
}

function handleMainRack() {
  selectRack(null);
}

function handleKitRack() {
  selectRack(Math.min(studioState.lastPad, studioState.g.drums.length - 1));
}

function handleKitBus() {
  selectRack("sum");
}

function handlePad({ index }: Command) {
  selectRack(index);
}

function handleListen({ index }: Command) {
  renderPad(index);
}

function handleSilence({ index }: Command) {
  update(() => (studioState.g.drums[index].muted = !studioState.g.drums[index].muted));
}

function handleIsolate({ index }: Command) {
  update(() => (studioState.g.drums[index].solo = !studioState.g.drums[index].solo));
}

function handleJumpRack({ key }: Command) {
  if (key === "Drums") selectRack("sum");
  const section = ["Main", "Drums"].includes(key) ? "main" : key;
  folded.delete(section);
  if (section !== "main") folded.delete("sends");
  rack();
  paint();
  $('[data-zone="' + section + '"] .terminal.out')?.scrollIntoView({
    block: "center",
    inline: "nearest",
  });
}

function handleLocalMix() {
  studioState.localMix = !studioState.localMix;
  draw();
}

function handleCopyPad() {
  studioState.copiedPad = structuredClone(studioState.g.kit.pads[studioState.focusPad!]);
  draw();
}

function handlePastePad() {
  const index = Number(studioState.focusPad),
    value = structuredClone(studioState.copiedPad);
  confirmLoad({
    kind: "pad",
    name: value.patch.name,
    destination: "Drum pad " + pad(Number(index) + 1),
    replaces: studioState.g.kit.pads[index].patch.name,
    accent: "drum",
    description: "Replaces this pad’s patch, level, pan, gate and choke group. Keeps the beat.",
    action: "Paste pad",
    apply: () =>
      update(() => {
        studioState.g.kit.pads[index] = value;
        studioState.localMix = hasLocalMix(value.patch);
      }),
  });
}
export const padCommands = {
  loadMain: handleLoadMain,
  loadPad: handleLoadPad,
  mainRack: handleMainRack,
  kitRack: handleKitRack,
  kitBus: handleKitBus,
  pad: handlePad,
  listen: handleListen,
  silence: handleSilence,
  isolate: handleIsolate,
  jumpRack: handleJumpRack,
  localMix: handleLocalMix,
  copyPad: handleCopyPad,
  pastePad: handlePastePad,
};
