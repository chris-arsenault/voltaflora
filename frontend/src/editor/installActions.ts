import { installDelayCard } from "./delayCard";
import { studioState } from "./state";
import { node } from "./selection";
import { toast, main, dlg } from "./dom";
import { rack } from "./rack";
import { paint } from "./animation";
import { inspectCable } from "./inspector";
import { studioAction } from "./studioController";
import { tabs } from "./transport";
import { draw } from "./draw";
import { layoutCommands } from "./layoutCommands";
import { padCommands } from "./padCommands";
import { sampleCommands } from "./sampleCommands";
import { transportCommands } from "./transportCommands";
import { mixCommands } from "./mixCommands";
import { moduleCommands } from "./moduleCommands";
import { projectCommands } from "./projectCommands";
import { routingCommands } from "./routingCommands";
export interface Command {
  action: string;
  key: string;
  index: number;
  detail: string;
  button: HTMLElement;
}
const commands = new Map<string, (cmd: Command) => void>(
  Object.entries({
    ...layoutCommands,
    ...padCommands,
    ...sampleCommands,
    ...transportCommands,
    ...mixCommands,
    ...moduleCommands,
    ...projectCommands,
    ...routingCommands,
  })
);
function selectRackItem(e: MouseEvent, j: HTMLElement | null) {
  if (studioState.group && j && !j.classList.contains("terminal")) {
    const id = j.dataset.id!;
    if (studioState.sel.length && node(studioState.sel[0]).section !== node(id).section)
      return toast("Group modules in one rack at a time.");
    studioState.sel = studioState.sel.includes(id)
      ? studioState.sel.filter((x) => x !== id)
      : [...studioState.sel, id];
    rack();
    paint();
  }
  const cord = (e.target as HTMLElement).closest<HTMLElement>("[data-edge]");
  if (cord && !studioState.chosen && !e.detail) inspectCable(+cord.dataset.edge!, e);
}
export function installActions() {
  document.addEventListener("change", (e) => {
    const select = e.target;
    if (!(select instanceof HTMLSelectElement) || !select.matches("#rack [data-spectrum-range]"))
      return;
    const id = select.closest<HTMLElement>("[data-id]")?.dataset.id;
    if (!id) return;
    studioState.spectrumRanges.set(id, select.value === "nyquist" ? "nyquist" : "music");
    paint();
  });
  installDelayCard();
  document.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-do]"),
      j = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
    if (!b) return selectRackItem(e, j);
    const [a, k, z] = b.dataset.do!.split(":"),
      i = +k;
    if (studioAction(a, k)) return;
    if (tabs.includes(a)) {
      studioState.chosen = "";
      if (studioState.tab !== a) {
        main.scrollTop = 0;
        studioState.rackScroll = false;
      }
      studioState.tab = a;
      draw();
      return;
    }
    if (dlg.open && !["saveGroup", "routes", "addmod", "rmMod", "pickRoute"].includes(a))
      dlg.close();
    commands.get(a)?.({ action: a, key: k, index: i, detail: z, button: b });
  });
}
