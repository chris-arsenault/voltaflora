import { icon, pad, esc, arr, btn } from "./dom";
import { studioState } from "./state";
import { expressionBar } from "../views/views";
import { view, active, clampActiveInstrument, instrumentAccent } from "./selection";
import { help } from "../components/hints";
import { strips } from "../library/sketch";
import { heldPrefix } from "../engine/laneSignals";
import { instrumentAt, instrumentCount, MAX_INSTRUMENTS } from "../library/multiInstrument";

export function targets() {
  const count = instrumentCount(studioState.g);
  const current = clampActiveInstrument();
  const instButtons: string[] = [];
  for (let i = 0; i < count; i++) {
    const cmd = i === 0 ? "mainRack" : "instRack:" + i;
    const label = count === 1 ? "Main" : "Inst " + (i + 1);
    const selected = studioState.focusPad === null && current === i;
    const patchName = instrumentAt(studioState.g, i).name || label;
    instButtons.push(
      `<button data-do="${cmd}" aria-pressed="${selected}" style="--ink:${instrumentAccent(i)}" title="${esc(patchName)}">${icon("keys")}${label}</button>`
    );
  }
  const addBtn =
    count < MAX_INSTRUMENTS
      ? `<button data-do="addInst" class="addInst" title="Add instrument (${count}/${MAX_INSTRUMENTS})" aria-label="Add instrument">${icon("add")}</button>`
      : "";
  const drumsBtn = `<button data-do="kitRack" aria-pressed="${studioState.focusPad !== null}">${icon("pads")}Drums</button>`;
  return `<div class="rackTabs" role="group" aria-label="Instrument">${instButtons.join("")}${addBtn}${drumsBtn}</div>`;
}

export function signalRow() {
  const options = studioState.g.drums.map((_, i: number) => [
    "pad" + (i + 1),
    pad(i + 1) + " · " + studioState.g.kit.pads[i].patch.name,
  ]);
  const count = instrumentCount(studioState.g);
  for (let i = 0; i < count; i++) {
    const title =
      count === 1
        ? "Main · newest held"
        : "Inst " + (i + 1) + " · " + instrumentAt(studioState.g, i).name + " · held";
    options.push([heldPrefix(i), title]);
  }
  if (!options.some(([k]) => k === studioState.laneSource)) studioState.laneSource = "pad1";
  const selector = `<select aria-label="Shared lane source" id="laneSource">${options.map(([id, name]) => '<option value="' + id + '" ' + (studioState.laneSource === id ? "selected" : "") + ">" + esc(name) + "</option>").join("")}</select>`;
  return expressionBar(
    view(),
    studioState.detailed,
    studioState.focusPad,
    studioState.laneSource,
    selector
  );
}

export function nameField(id: string, label: string, value: any) {
  return `<label class="inlineName" ${help({ title: value, body: "Click to rename the " + label.toLowerCase() + "." })}><input id="${id}" aria-label="${label} name" autocomplete="off" spellcheck="false" maxlength="96" value="${esc(value)}">${icon("editName")}</label>`;
}

export function padControls(p: any) {
  const slider = (
    key: string,
    label: string,
    min: number,
    max: number,
    scale: any,
    suffix: any,
    body: any
  ) => {
    const value = Math.round(p[key] * scale),
      pc = ((value - min) * 100) / (max - min);
    return `<div class="padParam" ${help({ title: label, body })}>
     <label>${label}<input type="number" data-pad-setting="${key}" aria-label="${label} value" data-scale="${scale}" min="${min}" max="${max}" step="1" value="${value}"><span>${suffix}</span></label>
     <input type="range" aria-label="Pad ${label.toLowerCase()}" data-pad-range="${key}" data-scale="${scale}" min="${min}" max="${max}" step="1" value="${value}" style="--pos:${pc}%;--base:${min < 0 ? 50 : 0}%">
   </div>`;
  };
  return `<div class="padIdentity"><small>${studioState.g.drums[Number(studioState.focusPad)] ? "Pad" : "Idle"} ${pad(Number(studioState.focusPad) + 1)}</small>${nameField("padTitle", "Pad", p.patch.name)}</div>
   <div class="padMix">
   ${slider("level", "Level", 0, 200, 100, "%", "Sets the pad gain before the kit bus. 100% is unity.")}
   ${slider("pan", "Pan", -100, 100, 100, "%", "Negative values pan left. Zero is center.")}
   ${slider("gate", "Gate", 1, 4000, 1, "ms", "How long each hit holds the gate open.")}
   <label class="chokeGroup" ${help({ title: "Choke group", body: "A hit cuts off other pads in the same group. Use this for open and closed hi-hats." })}>Choke<select aria-label="Choke group" data-pad-setting="choke">${arr(17, (i: any) => '<option value="' + i + '" ' + (p.choke === i ? "selected" : "") + ">" + (i || "Off") + "</option>")}</select></label>
   </div>`;
}

export function kitRack(cards: any) {
  const bus = studioState.focusPad === "sum",
    p = studioState.g.kit.pads[studioState.focusPad!],
    n = strips(active());
  const list = studioState.g.kit.pads
    .map(({ patch }: any, i: number) => {
      const r = studioState.g.drums[i],
        name = patch.name;
      return `<div data-lane="${i + 1}" class="padLine ${i === studioState.focusPad ? "current" : ""}">
     ${btn("listen:" + i, "", "play", "ghost", "Audition " + name)}
     ${btn("pad:" + i, "<small>" + pad(i + 1) + "</small><span>" + esc(name) + "</span>", "", "ghost padSelect", "Edit pad " + (i + 1) + " " + name)}
     ${btn("loadPad:" + i, "", "folder", "ghost padLoad", "Load patch into pad " + pad(i + 1) + " · " + name)}
     ${!r ? "<small>Idle</small>" : btn("silence:" + i, "M", "", r.muted ? "active" : "ghost", "Mute " + name) + btn("isolate:" + i, "S", "", r.solo ? "active" : "ghost", "Solo " + name)}
   </div>`;
    })
    .join("");
  const edit = bus ? "<strong>Kit bus</strong><small>Stereo sum</small>" : padControls(p);
  const actions =
    (bus
      ? btn("loadFx:kitBus", "Load effect", "folder", "ghost loadFx", "Load effect into kit bus")
      : btn("copyPad", "", "duplicate", "ghost", "Copy pad") +
        (studioState.copiedPad ? btn("pastePad", "", "paste", "ghost", "Paste pad") : "")) +
    btn(
      "localMix",
      "",
      "routing",
      studioState.localMix ? "active" : "ghost",
      studioState.localMix ? "Hide internal mixer and sends" : "Show internal mixer and sends"
    );
  return `<div class="kitGrid"><aside class="padRail"><strong>${esc(studioState.g.kit.kitName)}</strong>${list}${btn("kitBus", "Σ   Kit bus", "", bus ? "active" : "ghost")}</aside><div class="kitPanel"><div class="padTools">${edit}<div class="padActions">${actions}</div></div><div class="padGraph">${cards}</div></div></div>`;
}
