import { modal, esc, $, all } from "./dom";
import { layout } from "../engine/graph";
import { view, nice, clampActiveInstrument } from "./selection";
import { instrumentAt } from "../library/multiInstrument";
import { studioState } from "./state";
import { play } from "./playback";
import { playbackSequence } from "../views/patternStrip";
import { rewindDesk } from "../views/desk";
import { paint } from "./animation";
import { transport } from "./transport";
import { foot, scratchLoad } from "./scratchpad";
import { draw } from "./draw";
import { update } from "./history";
import { count } from "../sequencing/rhythm";
import type { Command } from "./installActions";
function handleFeedback() {
  modal(
    "One-sample boundaries",
    "<p>These connections use the previous sample. Put Unit Delay on a cable to choose where a loop stores its value. Moving panels leaves the signal unchanged.</p>" +
      layout(view())
        .delayed.map(([a, b]) => "<p>" + esc(nice(a)) + " → " + esc(nice(b)) + "</p>")
        .join("")
  );
}

async function handlePlay() {
  studioState.run = !studioState.run;
  await play();
}

async function handleStop() {
  studioState.run = false;
  studioState.phase = 0;
  studioState.elapsed = studioState.mode ? 0 : (playbackSequence(studioState.g).loop?.[0] ?? 0);
  if (!studioState.mode) rewindDesk();
  await play(true);
  paint();
}

function handleMute() {
  studioState.g.volume = studioState.g.volume ? 0 : 0.65;
  transport();
}

function handleTogglePanels() {
  studioState.showPanels = !studioState.showPanels;
  draw();
}

function handleScratchTool({ key, button }: Command) {
  studioState.scratchTool = key;
  $("#scratch").dataset.tool = key;
  for (const el of all(".scratchTools button")) el.setAttribute("aria-pressed", el === button);
}

function handleDrawer() {
  studioState.scratch = !studioState.scratch;
  foot();
}

async function handleScratch() {
  if (!studioState.mode) {
    studioState.prevRun = studioState.run;
    studioState.run = true;
    studioState.mode = 1;
    studioState.scratch = true;
  } else {
    studioState.run = studioState.prevRun;
    studioState.mode = 0;
  }
  draw();
  await play();
}

function handleStash() {
  const inst = instrumentAt(studioState.g, clampActiveInstrument());
  update(() => {
    studioState.g.loops ??= [];
    studioState.g.loops.push(
      structuredClone({ notes: studioState.g.notes[1], lanes: inst.lanes[1] })
    );
  });
}

function handleCopy() {
  const inst = instrumentAt(studioState.g, clampActiveInstrument());
  scratchLoad(
    "First bar of the sequence",
    structuredClone(inst.notes[0].filter((n) => n[0] < count(studioState.g)))
  );
}
export const transportCommands = {
  feedback: handleFeedback,
  play: handlePlay,
  stop: handleStop,
  mute: handleMute,
  togglePanels: handleTogglePanels,
  scratchTool: handleScratchTool,
  drawer: handleDrawer,
  scratch: handleScratch,
  stash: handleStash,
  copy: handleCopy,
};
