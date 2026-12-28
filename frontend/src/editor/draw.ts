import { studioState } from "./state";
import { ensureKit } from "../library/kit";
import { leaveDesk } from "../views/desk";
import { resolve } from "../engine/voices";
import { clampActiveInstrument, view } from "./selection";
import { laneCount } from "../engine/programs";
import { $ } from "./dom";
import { transport } from "./transport";
import { rack } from "./rack";
import { composer, refreshUsage, rollPlot } from "./scratchpad";
import { perform } from "../views/performUi";
import { requestDisplay } from "./samplePanel";
import { paint } from "./animation";

export function draw() {
  studioState.cableMenu?.hidePopover();
  ensureKit(studioState.g);
  clampActiveInstrument();
  if (
    typeof studioState.focusPad === "number" &&
    studioState.focusPad >= studioState.g.kit.pads.length
  )
    studioState.focusPad = 0;
  leaveDesk();
  if (studioState.tab !== "Rack") {
    studioState.poly = resolve(view());
    studioState.copies = laneCount(view());
  }
  const old = $("#board"),
    scroll = old?.scrollLeft || 0;
  transport();
  if (studioState.tab === "Rack") rack();
  if (studioState.tab === "Composer") composer();
  if (studioState.tab === "Perform") perform();
  refreshUsage();
  if (studioState.scratch) rollPlot(1);
  if ($("#board")) $("#board").scrollLeft = scroll;
  requestDisplay();
  paint();
}
