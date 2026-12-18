import { choose } from "./patchActions";
import { studioState } from "./state";
import { $, modal, btn } from "./dom";
import { transport } from "./transport";
import { requestDisplay } from "./samplePanel";
import { folded, view } from "./selection";
import { rack } from "./rack";
import { paint } from "./animation";
import { layout } from "../engine/graph";
import type { Command } from "./installActions";
function handleCancelWire() {
  choose("");
}

function handleRackScroll({ button }: Command) {
  studioState.rackScroll = !studioState.rackScroll;
  $("#rack").classList.toggle("scrollOnly", studioState.rackScroll);
  button.setAttribute("aria-pressed", String(studioState.rackScroll));
}

function handleTransportMore() {
  studioState.transportMore = !studioState.transportMore;
  transport();
  requestDisplay();
}

function handleDetailNotes() {
  studioState.detailed = !studioState.detailed;
  folded.delete("notes");
  studioState.chosen = "";
  rack();
  paint();
}

function handleRackMore() {
  const delayed = layout(view()).delayed;
  modal(
    "Rack options",
    '<div class="rackOptions">' +
      btn("group", "Group modules", "layers", "item") +
      btn("feedback", "Feedback boundaries · " + delayed.length, "cable", "item") +
      "</div>"
  );
}
export const layoutCommands = {
  cancelWire: handleCancelWire,
  rackScroll: handleRackScroll,
  transportMore: handleTransportMore,
  detailNotes: handleDetailNotes,
  rackMore: handleRackMore,
};
