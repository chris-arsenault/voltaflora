import { studioState } from "./state";
import { ensureKit } from "../library/kit";
import { leaveDesk } from "../views/desk";
import { resolve } from "../engine/voices";
import { clampActiveInstrument, folded, view } from "./selection";
import { currentDeskPage } from "../views/desk";
import { getDrumViewMode } from "../views/drumEditor";
import { saveUiViewState, type DeskPage, type StudioTab } from "../storage/uiViewState";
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
  saveUiViewState({
    tab: studioState.tab as StudioTab,
    folded: Array.from(folded, String),
    deskPage: currentDeskPage() as DeskPage,
    drumView: getDrumViewMode(),
  });
  refreshUsage();
  if (studioState.scratch) rollPlot(1);
  if ($("#board")) $("#board").scrollLeft = scroll;
  requestDisplay();
  paint();
}
