import { openMarketDrawer } from "../seedbank/marketStore";
import { clampActiveInstrument, selectInstrument, selectRack, folded } from "./selection";
import { studioState } from "./state";
import { renderPad } from "./deskController";
import { update } from "./history";
import { rack } from "./rack";
import { paint } from "./animation";
import { $, pad, toast } from "./dom";
import { draw } from "./draw";
import { confirmLoad } from "../components/loadConfirm";
import { parseEffectTarget } from "../library/effectRack";
import { hasLocalMix } from "../library/sketch";
import {
  addInstrument,
  duplicateInstrument,
  instrumentAt,
  removeInstrument,
} from "../library/multiInstrument";
import { isSourceChannel, sourceInstrumentIndex } from "../modules/summer";
import type { Command } from "./installActions";

function handleLoadMain() {
  const slot = clampActiveInstrument();
  openMarketDrawer({
    tab: "seedbank",
    kind: "patch",
    instrumentIndex: slot,
    label: instrumentAt(studioState.g, slot).name || `Inst ${slot + 1}`,
  });
}

function handleLoadPad({ index }: Command) {
  openMarketDrawer({
    tab: "seedbank",
    kind: "patch",
    padIndex: index,
    label: `Pad ${pad(index + 1)}`,
  });
}

function handleLoadFx({ key }: Command) {
  const fxTarget = parseEffectTarget(key || "A");
  const label = fxTarget.kind === "kitBus" ? "Kit Bus FX" : `Send ${fxTarget.bus}`;
  openMarketDrawer({ tab: "seedbank", kind: "fx", fxTarget, label });
}

function handleMainRack() {
  selectInstrument(0, true);
}

function handleInstRack({ index }: Command) {
  selectInstrument(index, true);
}

function handleAddInst() {
  let newIdx = 0;
  if (
    update(
      () => {
        newIdx = addInstrument(studioState.g);
      },
      () => {}
    )
  ) {
    selectInstrument(newIdx, studioState.tab === "Rack");
    toast("Added " + instrumentAt(studioState.g, newIdx).name);
  }
}

function handleDupInst() {
  let newIdx = 0;
  const cur = clampActiveInstrument();
  const rootSlot = { bank: studioState.bank, alternate: studioState.alternate };
  if (
    update(
      () => {
        newIdx = duplicateInstrument(studioState.g, cur, rootSlot);
      },
      () => {}
    )
  ) {
    selectInstrument(newIdx, studioState.tab === "Rack");
    toast("Duplicated to " + instrumentAt(studioState.g, newIdx).name);
  }
}

function handleRmInst({ key }: Command) {
  const targetIdx = key !== undefined && key !== "" ? +key : clampActiveInstrument();
  const removedName = instrumentAt(studioState.g, targetIdx).name;
  let nextIdx = 0;
  const rootSlot = { bank: studioState.bank, alternate: studioState.alternate };
  if (
    update(
      () => {
        nextIdx = removeInstrument(studioState.g, targetIdx, rootSlot);
        studioState.patchOriginals.splice(targetIdx, 1);
        studioState.bank = rootSlot.bank;
        studioState.alternate = rootSlot.alternate;
        studioState.activeInstrument = nextIdx;
      },
      () => {}
    )
  ) {
    selectInstrument(nextIdx, studioState.tab === "Rack");
    toast("Removed " + removedName + " · Undo to restore");
  }
}

function handleMuteInst({ index }: Command) {
  update(() => {
    const tr = instrumentAt(studioState.g, index);
    tr.muted = !tr.muted;
  });
}

function handleSoloInst({ index }: Command) {
  update(() => {
    const tr = instrumentAt(studioState.g, index);
    tr.solo = !tr.solo;
  });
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
  else if (isSourceChannel(key)) selectInstrument(sourceInstrumentIndex(key), true);
  const section = isSourceChannel(key) ? "main" : key;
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
  loadFx: handleLoadFx,
  mainRack: handleMainRack,
  instRack: handleInstRack,
  addInst: handleAddInst,
  dupInst: handleDupInst,
  rmInst: handleRmInst,
  muteInst: handleMuteInst,
  soloInst: handleSoloInst,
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
