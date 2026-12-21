import type { Patch } from "../engine/model";
import { instrumentAt, instrumentTracks, instrumentView } from "../library/instrumentRack";
import { esc } from "./dom";
import { studioState } from "./state";

// The first track also owns the shared mixer and sends. Compare only the
// instrument, in the same form whether it occupies the first slot or a layer.
function patchSnapshot(track: Patch): string {
  const patch = instrumentView(track);
  return JSON.stringify(patch, function (key, value) {
    if (key === "mini" || key === "closed") return undefined;
    if (key === "label" || key === "variations" || key === "lockInit") return undefined;
    // Imported samples already carry a content ID. Keep the PCM out of undo baselines.
    if (key === "data" && this.id) return undefined;
    // A step up and back can leave floating-point noise below rack text precision.
    return typeof value === "number" ? Math.round(value * 1e12) / 1e12 : value;
  });
}

const modified: boolean[] = [];

export function refreshPatchMarks(changed?: Patch) {
  const { g, patchOriginals } = studioState;
  instrumentTracks(g).forEach((track, index) => {
    if (changed && changed !== track) return;
    const current = patchSnapshot(track);
    patchOriginals[index] ??= current;
    const dirty = current !== patchOriginals[index];
    if (modified[index] === dirty) return;
    modified[index] = dirty;
    for (const mark of document.querySelectorAll(`[data-patch-mark="${index}"]`)) {
      mark.textContent = dirty ? "*" : "";
    }
  });
}

export function instrumentName(index: number): string {
  return instrumentAt(studioState.g, index).name || `Instrument ${index + 1}`;
}

export function patchLabel(index: number): string {
  const name = esc(instrumentName(index));
  return `<span class="patchLabel" title="${name}"><span>${name}</span><span data-patch-mark="${index}">${modified[index] ? "*" : ""}</span></span>`;
}
