import { renderWorkspace } from "../workspace";
import { studioState } from "./state";
import { nameOf } from "../documents/documents";
import { patterns } from "./scratchpad";
import { checkpoint, sync } from "./history";
import { pad } from "./dom";
import { count, beat } from "../sequencing/rhythm";
import { ensureAudio } from "./playback";
import { clampActiveInstrument } from "./selection";
import { getVariationSlot } from "../library/multiInstrument";
import { syncAudioHealth } from "./audioHealth";

const visualizer = {
  connect: () => ensureAudio(),
  isPlaying: () =>
    studioState.run || Boolean(studioState.display.preview) || studioState.auditions.length > 0,
};

export const tabs = ["Rack", "Composer", "Perform"];

function changeSwing(feel: string, amount: number) {
  studioState.g.swing = { feel, amount };
  sync();
}
export function renderControls() {
  const activeSlot = getVariationSlot(studioState.g, clampActiveInstrument(), {
    bank: studioState.bank,
    alternate: studioState.alternate,
  });
  renderWorkspace({
    session: studioState.g,
    tab: studioState.tab,
    bank: activeSlot.bank,
    running: studioState.run,
    visualizer,
    mode: studioState.mode,
    expanded: studioState.transportMore,
    showPanels: studioState.showPanels,
    project: nameOf(studioState.g, "project"),
    clock: clockText(),
    scratch: studioState.scratch,
    pattern: studioState.pattern,
    patterns,
    scratchTool: studioState.scratchTool,
    checkpoint,
    changeSwing,
  });
  syncAudioHealth();
}

export function clockText() {
  return (
    pad(studioState.mode ? 1 : studioState.elapsed + 1) +
    "." +
    pad(1 + Math.floor(studioState.phase * studioState.g.meter[0])) +
    "." +
    pad(1 + (Math.floor(studioState.phase * count(studioState.g)) % beat(studioState.g)))
  );
}

export function transport() {
  renderControls();
  sync();
}
