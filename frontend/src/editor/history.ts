import { studioState } from "./state";
import type { ModuleNode } from "../engine/model";
import { loadBanks } from "../samples/sampleBanks";
import { paint } from "./animation";
import { toast, $ } from "./dom";
import { ensureKit } from "../library/kit";
import { validate } from "../modules/modules";
import { active, activeWorkletFocus, clampActiveInstrument } from "./selection";
import { identity } from "../sequencing/music";
import { publisher } from "./playback";
import { playbackSequence } from "../views/patternStrip";
import { draw } from "./draw";
import { recovery } from "../documents/recovery";
import { scheduleProjectAutosave } from "../storage/studioSessionBridge";
import { refreshPatchMarks } from "./patchLabels";

function editorSnapshot() {
  return {
    g: studioState.g,
    alternate: studioState.alternate,
    bank: studioState.bank,
    patchOriginals: studioState.patchOriginals,
  };
}

export function snapshot() {
  return JSON.stringify(editorSnapshot());
}

export function restore(value: any) {
  ({
    g: studioState.g,
    alternate: studioState.alternate,
    bank: studioState.bank,
    patchOriginals: studioState.patchOriginals,
  } = JSON.parse(value));
  clampActiveInstrument();
}

export function checkpoint() {
  scratchStore.schedule();
  scheduleProjectAutosave();
  studioState.undo.push(snapshot());
  if (studioState.undo.length > 65) studioState.undo.shift();
  studioState.redo = [];
}

export function warmBanks() {
  const sig = [
    studioState.g,
    ...(studioState.g.layers || []),
    ...(studioState.g.kit?.pads || []).map((p: any) => p.patch),
    studioState.g.kit?.bus,
  ]
    .flatMap((t) => t?.nodes?.map((n: ModuleNode) => n.sample?.bank).filter(Boolean) || [])
    .join(",");
  if (studioState.bankSignature === sig) return;
  studioState.bankSignature = sig;
  if (!sig) {
    studioState.banksLoading = false;
    loadBanks(studioState.g, studioState.work);
    return;
  }
  studioState.banksLoading = true;
  loadBanks(studioState.g, studioState.work)
    .then(() => {
      studioState.banksLoading = false;
      paint();
    })
    .catch((e) => {
      studioState.bankSignature = "";
      studioState.banksLoading = false;
      toast(e.message);
    });
}

function validateAllRacks(): void {
  ensureKit(studioState.g);
  validate(studioState.g);
  for (const layer of studioState.g.layers || []) validate(layer);
  if (studioState.focusPad !== null && active() !== studioState.g) validate(active());
}

export function sync() {
  scratchStore.schedule();
  scheduleProjectAutosave();
  clampActiveInstrument();
  warmBanks();
  validateAllRacks();
  refreshPatchMarks();
  if (studioState.work) {
    for (const t of [studioState.g, ...(studioState.g.layers || [])])
      for (const ns of t.notes) identity(ns);
    publisher.send(studioState.work, playbackSequence(studioState.g));
    studioState.work.port.postMessage({
      focusPad: activeWorkletFocus(),
      scratchInstrument: clampActiveInstrument(),
    });
  }
  for (const [k, h] of [
    ["undo", studioState.undo],
    ["redo", studioState.redo],
  ])
    if ($("[data-do=" + k + "]")) $("[data-do=" + k + "]").disabled = !h.length;
}

export function update(fn: any, refresh = draw) {
  const before = snapshot();
  try {
    fn();
    clampActiveInstrument();
    validateAllRacks();
  } catch (e: any) {
    restore(before);
    toast(e.message);
    draw();
    return false;
  }
  studioState.undo.push(before);
  if (studioState.undo.length > 65) studioState.undo.shift();
  studioState.redo = [];
  refresh();
  return true;
}

export const scratchStore = recovery(editorSnapshot, toast);
