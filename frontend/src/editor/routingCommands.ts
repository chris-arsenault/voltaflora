import { disarm, ensureLane } from "../views/automationUi";
import { rack } from "./rack";
import { paint } from "./animation";
import { studioState } from "./state";
import { toast } from "./dom";
import { active, view } from "./selection";
import { update } from "./history";
import { count } from "../sequencing/rhythm";
import { showAutomation } from "../views/desk";
import { draw } from "./draw";
import { mods } from "./routes";
import { ports, clamp } from "../modules/modules";
import { domains } from "../engine/bindings";
import type { Mapping } from "../engine/model";
import { resolve } from "../engine/voices";
import { composer } from "./scratchpad";
import type { Command } from "./installActions";
function handleDisarm() {
  disarm();
  rack();
  paint();
}

function handleAutomate() {
  if (studioState.mode && studioState.focusPad !== null)
    return toast("Turn off Scratchpad to automate the drum rack.");
  const rack = active();
  update(
    () =>
      ensureLane(
        rack,
        studioState.mode,
        studioState.target,
        count(studioState.g) * (studioState.mode ? 1 : studioState.g.bars)
      ),
    () => {
      showAutomation();
      studioState.tab = "Composer";
      draw();
    }
  );
}

function handleRoutes() {
  mods("");
}

function handlePickRoute({ index }: Command) {
  mods(studioState.target, index);
}

function handleAddmod() {
  const dest = studioState.target || Object.keys(ports(view(), "params"))[0];
  if (!dest) {
    toast("Add a module first");
    return;
  }
  const src = Object.keys(ports(view(), "outputs")).find((k) => {
    if (domains[ports(view(), "outputs")[k]].structured) return false;
    if (active().mods.some((m: Mapping) => m.dest === dest && m.src === k)) return false;
    try {
      resolve({ ...view(), mods: active().mods.concat({ src: k, dest }) });
      return true;
    } catch {
      return false;
    }
  });
  if (!src) {
    toast("No unused compatible source. Add a shared source or change scope.");
    return;
  }
  update(() => active().mods.push({ src, dest, depth: 0.2, curve: 1 }));
  mods(studioState.target, active().mods.length - 1);
}

function handleRmMod({ index }: Command) {
  update(() => active().mods.splice(index, 1));
  mods();
}

function handleOctDown({ action }: Command) {
  studioState.oct = clamp(studioState.oct + (action === "octUp" ? 12 : -12), 0, 96);
  composer();
}

function handleSource() {
  update(() => (studioState.g.clip = true));
}
export const routingCommands = {
  disarm: handleDisarm,
  automate: handleAutomate,
  routes: handleRoutes,
  pickRoute: handlePickRoute,
  addmod: handleAddmod,
  rmMod: handleRmMod,
  octDown: handleOctDown,
  octUp: handleOctDown,
  source: handleSource,
};
