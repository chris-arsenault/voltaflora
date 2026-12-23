import type { ModuleNode } from "../engine/model";
import { connectedDomain } from "../modules/modules";
import { delayControlLabel, delayControlShown } from "../modules/delayLayout";
import { esc } from "./dom";
import { update } from "./history";
import { cname, graphForId, node } from "./selection";

const input = (n: ModuleNode) => connectedDomain(graphForId(n.id), n.id + ".In");

export const delayKnobShown = (n: ModuleNode, key: string) => delayControlShown(n, key, input(n));
export const knobLabel = (n: ModuleNode, key: string) =>
  n.t === "delay" ? delayControlLabel(n, key, input(n)) : key;

/** True when this control decides which other controls its card shows. */
export const changesDelayCard = (key: string) =>
  /\.(Type|PingPong)$/.test(key) && node(key.split(".")[0])?.t === "delay";

/** The clock and side settings of a Delay, kept on its card. */
export function delayTools(n: ModuleNode): string {
  const choice = (key: string, label: string, current: string, options: string[][]) =>
    `<select class="timeChoice" data-delay-option="${key}" aria-label="${esc(cname(n.id))} ${label}">` +
    options
      .map(
        ([value, name]) =>
          `<option value="${value}"${value === current ? " selected" : ""}>${name}</option>`
      )
      .join("") +
    "</select>";
  return (
    '<div class="delayTools">' +
    choice("sync", "clock", String(Boolean(n.sync)), [
      ["false", "Free ms"],
      ["true", "Sync"],
    ]) +
    choice("mode", "sides", n.mode ?? "Auto", [
      ["Auto", "Auto L/R"],
      ["Linked", "Linked"],
      ["Split", "Split L/R"],
    ]) +
    "</div>"
  );
}

export function installDelayCard() {
  document.addEventListener("change", (e) => {
    const select = e.target;
    if (!(select instanceof HTMLSelectElement) || !select.matches("#rack [data-delay-option]"))
      return;
    const id = select.closest<HTMLElement>("[data-id]")?.dataset.id;
    if (!id) return;
    const key = select.dataset.delayOption!;
    update(() => {
      node(id)[key] = key === "sync" ? select.value === "true" : select.value;
    });
  });
}
