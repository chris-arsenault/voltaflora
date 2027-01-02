import type { ModuleDefinition, Patch, ModuleNode } from "../engine/model";
import { isAutoSumAnalysis, isBoundary, reductions, domains, owner } from "../engine/voices";
import { select, safe } from "./studio";
import { types } from "../modules/modules";
import { isAnalogFilter, resolveAnalog, supportsAnalog } from "../modules/analog";

function analogBoxMarkup(n: ModuleNode): string {
  if (!supportsAnalog(n.t)) return "";
  const filter = isAnalogFilter(n.t);
  const cfg = resolveAnalog(n.analog, filter);
  let controls = "";
  if (cfg.on) {
    if (filter) {
      controls += select("Circuit", "scope.analog_circuit", cfg.circuit, [
        ["OTA", "OTA cascade (Roland / SSI)"],
        ["Ladder", "Transistor ladder (Moog)"],
        ["MS20", "Sallen-Key diode (MS-20)"],
        ["SEM", "State-variable (Oberheim SEM)"],
      ]);
    }
    controls +=
      `<label>Voice tolerance %<input data-setting="scope.analog_tol" type="number" min="0" max="100" value="${Math.round(cfg.tol * 100)}"></label>` +
      `<label>Thermal drift %<input data-setting="scope.analog_drift" type="number" min="0" max="100" value="${Math.round(cfg.drift * 100)}"></label>` +
      `<label>Circuit warmth %<input data-setting="scope.analog_warmth" type="number" min="0" max="100" value="${Math.round(cfg.warmth * 100)}"></label>`;
    if (n.t === "filter") {
      controls += `<label>Pitch keytrack %<input data-setting="scope.analog_track" type="number" min="0" max="100" value="${Math.round(cfg.track * 100)}"></label>`;
    }
  }
  const desc = filter
    ? "2×-oversampled Zero-Delay Feedback stage saturation, resonance bass compensation, and per-voice component drift."
    : "Free-running voice phase, capacitor-discharge waveform curvature, and per-voice calibration & thermal pitch drift.";
  return (
    `<div class="analogBox ${cfg.on ? "on" : ""}">` +
    `<label class="analogToggle"><input type="checkbox" data-setting="scope.analog_on" ${cfg.on ? "checked" : ""}><strong>Analog emulation</strong></label>` +
    `<p class="analogNote">${desc}</p>` +
    (controls ? `<div class="formGrid analogGrid">${controls}</div>` : "") +
    `</div>`
  );
}

export function summary(n: ModuleNode, g: Patch, poly: any, count: number) {
  if (types[n.t].global) return "Global ×1";
  if (isAutoSumAnalysis(n.t)) return "Shared ×1 · auto-sums voices";
  if (isBoundary(n)) {
    const src = g.wires.find((e) => e[1] === n.id + ".In")?.[0];
    return (
      (src ? (poly.has(owner(src)) ? count : 1) : 0) + " → 1 · " + reductions[n.t][3][n.method ?? 0]
    );
  }
  const copies = n.local?.count ?? 1;
  const analogTag = supportsAnalog(n.t) && n.analog?.on ? " · Analog" : "";
  return (
    (poly.has(n.id) ? "Voice ×" + count : "Shared ×1") +
    (copies > 1 ? " · " + copies + " osc" : "") +
    analogTag +
    (n.scope === "voice" || n.scope === "shared" ? " · fixed" : "")
  );
}
function voiceGuidance(
  n: ModuleNode,
  d: ModuleDefinition,
  poly: Set<string>,
  btn: (cmd: string, label: string, icon?: string, cls?: string, title?: string) => string
): string {
  if (isAutoSumAnalysis(n.t)) {
    return `<p class="scopeHelp">Runs once (Shared) and automatically sums stereo and polyphonic voices—patch any output directly into In.</p>`;
  }
  if (isBoundary(n)) {
    return `<p class="scopeHelp">Collapses polyphonic voice lanes into 1 shared signal so downstream Shared effects or modulation can read it. Voice Sum includes release tails.</p>`;
  }
  if (n.t === "clip") {
    return `<p class="scopeHelp">Clip supplies per-voice notes and triggers from the active editor.</p>`;
  }
  const canMux = poly.has(n.id) && !d.global && !d.perVoice && n.t !== "scope";
  const muxBtn = canMux
    ? `<div class="muxRow">${btn("muxToShared:" + n.id, "Combine voices → Shared", "layers", "soft", "Insert Voice Sum / Stereo Sum on polyphonic inputs and switch this module to Shared")}</div>`
    : "";
  const unisonTip = ["osc", "osc3", "complex", "terrain"].includes(n.t)
    ? " Local unison mixes inside the oscillator; instrument unison creates separate voice lanes."
    : "";
  return (
    `<p class="scopeHelp"><strong>Auto</strong> follows cables (per-voice if fed by Note/oscillators). ` +
    `<strong>Shared</strong> runs once—combine polyphonic voices first with <em>Voice Sum</em> (mono), <em>Stereo Sum</em> (stereo), <em>Voice Reduce</em> (CV), or <em>Voice Select</em> (pitch).${unisonTip}</p>` +
    muxBtn
  );
}
export function scopePanel(n: ModuleNode, g: any, poly: any, count: number, btn: any) {
  const d = types[n.t],
    method = n.method ?? 0;
  let inputs = "";
  if (isBoundary(n)) {
    const opts = reductions[n.t][3];
    if (n.t === "voiceselect")
      inputs += select("Signal type", "scope.domain", n.domain ?? "pitch", domains);
    if (opts.length > 1)
      inputs += select(
        "Operation",
        "scope.method",
        method,
        opts.map((s, i) => [i, s])
      );
    if ((n.t === "voiceselect" && method === 4) || (n.t === "gatereduce" && method === 2))
      inputs += select(
        method === 4 ? "Lane" : "Threshold",
        "scope.index",
        n.index ?? 1,
        Array.from({ length: 32 }, (_, i) => i + 1)
      );
    if (n.t === "voicereduce")
      inputs += select("Include", "scope.all", !!n.all, [
        [false, "Held notes"],
        [true, "All lanes"],
      ]);
  } else {
    if (n.t === "env")
      inputs += select("Contour", "scope.contour", n.contour ?? 1, [
        [0.5, "Rounded"],
        [1, "Natural"],
        [2, "Exponential"],
        [4, "Steep"],
      ]);
    if (n.t !== "clip" && !d.global && !d.perVoice && !isAutoSumAnalysis(n.t))
      inputs += select("Execution", "scope.scope", n.scope ?? "auto", [
        ["auto", "Auto"],
        ["voice", "Per voice"],
        ["shared", "Shared"],
      ]);
    if (["osc", "osc3", "complex", "terrain", "wavetable"].includes(n.t)) {
      inputs += select(
        "Oscillator unison",
        "scope.count",
        n.local?.count ?? 1,
        [1, 2, 3, 4, 5, 6, 7, 8]
      );
      if ((n.local?.count ?? 1) > 1)
        inputs += `<label>Detune ± ct<input data-setting="scope.cents" data-default="10" type="number" min="0" max="100" value="${n.local.cents}"></label>`;
    }
  }
  const showVoice = Boolean(inputs) || isAutoSumAnalysis(n.t) || isBoundary(n);
  const settingsGrid = inputs ? `<div class="formGrid scopeSettings">${inputs}</div>` : "";
  const voice = showVoice
    ? `<div class="scopeSummary">${safe(summary(n, g, poly, count))}</div>${settingsGrid}${voiceGuidance(n, d, poly, btn)}`
    : "";
  const descInput = `<label class="modDescField">Description / label <small>(max 40 chars)</small><input type="text" maxlength="40" data-setting="scope.desc" placeholder="e.g. pre filter sum" value="${safe(n.desc ?? "")}"></label>`;
  return `<p class="scopeDescription">${safe(d.description)}</p>${descInput}${analogBoxMarkup(n)}${voice}<div id="scopeError" role="alert"></div>
 <div class="voiceStrip">
 <div class="grow"></div>${n.bundle ? btn("collapse:" + n.bundle, "Fold group", "collapse") : ""}${btn("dup:" + n.id, "Duplicate", "duplicate")}${btn("unplug:" + n.id, "Disconnect", "cable")}</div>`;
}
