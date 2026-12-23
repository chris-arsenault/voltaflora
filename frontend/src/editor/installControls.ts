import { draw } from "./draw";
import { changesDelayCard } from "./delayCard";
import { studioChange, setStudio } from "./studioController";
import { studioState } from "./state";
import { rack } from "./rack";
import { paint } from "./animation";
import { checkpoint, sync, update } from "./history";
import { active, targetGraph, param, val, node } from "./selection";
import { $, pad, toast } from "./dom";
import { clamp, norm } from "../modules/modules";
import { setKnob } from "./patchActions";
import { anchorAutomation } from "../sequencing/automation";
import { resizeSong } from "../sequencing/patterns";
import { count, ticks } from "../sequencing/rhythm";
import type { DrumRow } from "../engine/model";
import { scratchLoad, patterns, notesFor } from "./scratchpad";
import { mods } from "./routes";
import { knob } from "./moduleCard";
import { refreshDepths } from "./modulation";

export function installControls() {
  document.addEventListener("focusin", (e) => {
    if ((e.target as HTMLInputElement).matches(".inlineName input"))
      (e.target as HTMLInputElement).select();
  });

  document.onchange = async (e) => {
    const t = e.target as HTMLInputElement;
    if (studioChange(t)) return;
    if (t.id === "laneSource") {
      studioState.laneSource = t.value;
      studioState.chosen = "";
      rack();
      paint();
      return;
    }
    if (t.id === "instTitle") {
      const value = t.value.trim();
      if (!value || value === t.defaultValue) {
        t.value = t.defaultValue;
        return;
      }
      checkpoint();
      active().name = active().label = value;
      t.value = t.defaultValue = value;
      sync();
      rack();
      paint();
      return;
    }
    if (t.id === "projectName" || t.id === "padTitle") {
      const project = t.id === "projectName",
        value = t.value.trim();
      if (!value || value === t.defaultValue) {
        t.value = t.defaultValue;
        return;
      }
      checkpoint();
      if (project) studioState.g.projectName = value;
      else {
        active().name = active().label = value;
        const row = $(".padLine.current .padSelect span");
        if (row) row.textContent = value;
      }
      t.value = t.defaultValue = value;
      t.parentElement!.dataset.help = JSON.stringify({
        title: value,
        body: "Click to rename the " + (project ? "project" : "pad") + ".",
      });
      sync();
      if (!project) {
        const row = $(".padLine.current");
        for (const [cmd, text] of [
          ["listen", "Audition "],
          ["pad", "Edit pad " + (Number(studioState.focusPad) + 1) + " "],
          ["loadPad", "Load patch into pad " + pad(Number(studioState.focusPad) + 1) + " · "],
          ["silence", "Mute "],
          ["isolate", "Solo "],
        ]) {
          const b = row.querySelector('[data-do="' + cmd + ":" + studioState.focusPad + '"]');
          if (b) {
            b.title = text + value;
            b.setAttribute("aria-label", text + value);
          }
        }
        const option = $(
          '#laneSource option[value="pad' + (Number(studioState.focusPad) + 1) + '"]'
        );
        if (option) option.textContent = pad(Number(studioState.focusPad) + 1) + " · " + value;
      }
      return;
    }
    if (t.dataset.padSetting || t.dataset.padRange) {
      const field = t.dataset.padSetting || t.dataset.padRange;
      if (!t.value) {
        t.value = t.defaultValue;
        t.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
      const value =
        t.tagName === "SELECT"
          ? +t.value
          : clamp(Math.round(+t.value), +t.min, +t.max) / (Number(t.dataset.scale) || 1);
      if (t.tagName === "INPUT") {
        const parent = t.closest(".padParam");
        for (const input of parent!.querySelectorAll("input"))
          input.value = input.defaultValue = String(Math.round(value * Number(t.dataset.scale)));
        t.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return update(
        () => (studioState.g.kit.pads[studioState.focusPad!][field!] = value),
        () => {
          sync();
          paint();
        }
      );
    }
    if (t.dataset.time) {
      const key = t.dataset.time;
      checkpoint();
      setKnob(key, norm(param(key), +t.value));
      if (changesDelayCard(key)) draw();
      $('[data-time="' + key + '"]')?.focus({ preventScroll: true });
      return;
    }
    if (["beats", "unit"].includes(t.id)) {
      update(() => {
        anchorAutomation(studioState.g);
        const bit = t.id === "beats" ? 0 : 1;
        const valNum = +t.value;
        studioState.g.meter[bit] = valNum;
        for (const layer of studioState.g.layers || []) layer.meter[bit] = valNum;
        resizeSong(studioState.g, studioState.g.bars);
      });
      if (
        studioState.g.notes[1].some((n) => n[0] >= count(studioState.g)) ||
        studioState.g.notes[0].some((n) => n[0] >= count(studioState.g) * studioState.g.bars) ||
        Object.values<any>(studioState.g.patterns?.bank || {}).some((ns) =>
          ns.some((n: any) => n[0] >= count(studioState.g))
        ) ||
        Object.values<any>(studioState.g.drumPatterns?.bank || { 1: studioState.g.drums }).some(
          (rows) =>
            rows.some((row: DrumRow, i: any) =>
              row.hits.some((v) => v >= ticks(studioState.g) * (studioState.g.drums[i].bars || 1))
            )
        )
      )
        toast("Events beyond this bar are preserved and silent.");
    }
    if (t.id === "bpm") update(() => (studioState.g.bpm = clamp(+t.value, 35, 250)));
    if (t.id === "stash" && t.value !== "") {
      const i = +t.value,
        x = structuredClone(studioState.g.loops[i]);
      t.value = "";
      return scratchLoad("Loop " + (i + 1), x.notes, x.lanes);
    }
    if (t.id === "pattern" && +t.value < patterns.length) {
      const i = +t.value;
      t.value = String(
        patterns.includes(studioState.pattern)
          ? patterns.indexOf(studioState.pattern)
          : patterns.length
      );
      return scratchLoad(patterns[i], notesFor(i), null, patterns[i]);
    }
    if (t.dataset.field && t.type !== "range") {
      const k = t.dataset.field,
        m = targetGraph().mods[+t.closest<HTMLElement>(".lane")!.dataset.mod!];
      let value: string | number = t.value;
      if (k === "curve" && value === "drawn") return;
      if (t.type === "number") {
        value = clamp(Math.round(+value), +t.min, +t.max);
        if (k === "low" || k === "high") {
          value /= 127;
          if ((k === "low" && value >= (m.high ?? 1)) || (k === "high" && value <= (m.low ?? 0))) {
            toast("Min must be below Max");
            mods();
            return;
          }
        }
      }
      update(() => {
        if (k === "curve") delete m.transfer;
        m[k] = k === "curve" ? +value : value;
      });
      mods();
    }
  };

  document.oninput = (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.padRange || (t.dataset.padSetting && t.type === "number")) {
      const field = t.closest(".padParam"),
        range = field!.querySelector<HTMLInputElement>("[type=range]")!,
        value = field!.querySelector<HTMLInputElement>("[type=number]")!;
      if (t === range) value.value = range.value;
      else if (t.value) range.value = t.value;
      range.style.setProperty(
        "--pos",
        (100 * (+range.value - Number(range.min))) / (Number(range.max) - Number(range.min)) + "%"
      );
      return;
    }
    if (t.dataset.setting && t.type === "range") {
      setStudio(t);
      return;
    }
    if (t.id === "baseline") {
      setKnob(studioState.target, +t.value);
      $("#val").textContent = val(param(studioState.target), +t.value);
    }
    if (t.id === "volume") {
      studioState.g.volume = +t.value / 100;
      $("#vol").textContent = t.value + "%";
      sync();
    }
    if (t.dataset.field === "depth") {
      const modList = targetGraph().mods;
      modList[+t.closest<HTMLElement>(".lane")!.dataset.mod!].depth = +t.value / 100;
      t.nextElementSibling!.textContent = t.value + "%";
      $("#routeDepth").textContent = t.value + "%";
      sync();
      const key = modList[+t.closest<HTMLElement>(".lane")!.dataset.mod!].dest,
        el = $('[data-knob="' + key + '"]');
      if (el) el.outerHTML = knob(node(key.split(".")[0]), key.split(".")[1]);
      refreshDepths();
    }
  };
}
