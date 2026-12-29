import type { Quantize } from "../engine/synthTypes";
import { instrumentCount } from "../library/multiInstrument";
import * as diff from "../rig/diff";
import {
  type BenchKind,
  type ProjectRig,
  type RigPatch,
  type TransitionProfile,
  type TransitionStep,
  type TransitionTarget,
} from "../rig/model";
import { formatRoot, type ResolvedKey } from "../sequencing/keyMap";
import { scaleGroups } from "../sequencing/scales";
import { esc, toast } from "../editor/dom";
import { studioState } from "../editor/state";
import { listControllableKnobs, type PerformSessionView } from "./performLive";
import {
  isPerSlotKeyMap,
  queryField,
  readField,
  readPatchFromForm,
  summarizePatch,
  tryNormalizeKey,
} from "./performPatchForm";

export type PatchKind = "state" | "cue" | "layer";
export type DeckFormKind = null | PatchKind | "transition";
export type PatchSection = "states" | "cues" | "layers";

export interface DeckUiState {
  openForm: DeckFormKind;
  editingName: string | null;
  captureLive: boolean;
  draftKnobs: Array<{ address: string; value: number }>;
  draftSteps: TransitionStep[];
  draftPatch: RigPatch;
  draftName: string;
  draftTr: TransitionProfile;
}

export interface DeckActions {
  onTriggerState: (name: string) => void;
  onTriggerCue: (name: string) => void;
  onToggleLayer: (name: string) => void;
  onDelete: (kind: PatchKind | "transition", name: string) => void;
  onSavePatch: (kind: PatchKind, name: string, patch: RigPatch, ui: DeckUiState) => void;
  onSaveTransition: (name: string, profile: TransitionProfile, ui: DeckUiState) => void;
}

const QUANTIZES: readonly Quantize[] = ["immediate", "beat", "bar", "loop"];
export const SECTION_FOR: Record<PatchKind, PatchSection> = {
  state: "states",
  cue: "cues",
  layer: "layers",
};

export function createDeckUiState(): DeckUiState {
  return {
    openForm: null,
    editingName: null,
    captureLive: true,
    draftKnobs: [],
    draftSteps: [],
    draftPatch: {},
    draftName: "",
    draftTr: { quantize: "bar" },
  };
}

export function optList(items: ReadonlyArray<string>, sel: string, blankLabel?: string): string {
  const first = blankLabel ? `<option value="">${esc(blankLabel)}</option>` : "";
  const body = items
    .map((v) => {
      const s = v === sel ? " selected" : "";
      return `<option value="${esc(v)}"${s}>${esc(v)}</option>`;
    })
    .join("");
  return first + body;
}

function renderKnobEditor(ui: DeckUiState): string {
  const knobOpts = listControllableKnobs()
    .map((k) => `<option value="${esc(k.address)}">${esc(k.address)} (${k.value})</option>`)
    .join("");
  const pills = ui.draftKnobs
    .map(
      (k, i) =>
        `<span class="perfChip"><code>${esc(k.address)}=${k.value}</code><button type="button" class="ghost perfChipRm" data-deck="rm-knob" data-idx="${i}" aria-label="Remove ${esc(k.address)}">×</button></span>`
    )
    .join("");
  return `<div class="perfSubBlock"><div class="perfSubHead"><span>Knob overrides</span></div><div class="perfInlineRow"><select data-deck-field="knob-addr" aria-label="Knob address">${knobOpts}</select><input type="number" min="0" max="1" step="0.01" value="0.75" data-deck-field="knob-val" aria-label="Knob value" /><button type="button" data-deck="add-knob">+ Add</button></div><div class="perfChips">${pills}</div></div>`;
}

function renderSlotSelects(rig: ProjectRig, p: RigPatch): string {
  const ids = (k: BenchKind) => ["$base", ...Object.keys(rig.bench[k]).sort()];
  const row = (field: string, label: string, kind: BenchKind, cur?: string) =>
    `<label class="perfField"><span>${label}</span><select data-deck-field="${field}" aria-label="${label}">${optList(ids(kind), cur ?? "", "(unchanged)")}</select></label>`;
  const instRows = diff
    .slotsOf(instrumentCount(studioState.g))
    .map((s) => row(`inst${s}Patch`, `Inst ${s} Patch`, "patch", p.inst?.[s]?.patch))
    .join("");
  return `<div class="perfFormGrid">${instRows}${row("fxA", "Send A FX", "fx", p.fx?.A)}${row("fxB", "Send B FX", "fx", p.fx?.B)}${row("fxC", "Send C FX", "fx", p.fx?.C)}${row("drumsBeat", "Drums Beat", "drums", p.drums?.beat)}${row("drumsKit", "Drums Kit", "kit", p.drums?.kit)}${row("sequence", "Sequence", "sketch", p.sequence)}</div>`;
}

function formLabelFor(kind: PatchKind, editing: boolean): string {
  if (editing) return `Edit ${kind}`;
  return kind === "state" ? "Capture State" : `New ${kind}`;
}

function selectedKeyRoot(key: RigPatch["key"], resolved: ResolvedKey | null): string {
  if (key === null) return "$reset";
  return resolved ? String(resolved.root) : "";
}

function renderKeyRootOptions(p: RigPatch, resolved: ResolvedKey | null): string {
  const sel = selectedKeyRoot(p.key, resolved);
  const blankLabel = isPerSlotKeyMap(p.key) ? "— (per-slot)" : "—";
  const opt = (val: string, label: string) =>
    `<option value="${esc(val)}"${val === sel ? " selected" : ""}>${esc(label)}</option>`;
  const roots = Array.from({ length: 12 }, (_, i) => opt(String(i), formatRoot(i))).join("");
  return opt("", blankLabel) + opt("$reset", "Reset") + roots;
}

function renderKeyScaleOptions(selected: string): string {
  return scaleGroups
    .map(
      (g) =>
        `<optgroup label="${esc(g.label)}">${Object.keys(g.scales)
          .map(
            (name) =>
              `<option value="${esc(name)}"${name === selected ? " selected" : ""}>${esc(name)}</option>`
          )
          .join("")}</optgroup>`
    )
    .join("");
}

function renderKeyField(p: RigPatch): string {
  const resolved = tryNormalizeKey(p.key);
  const selScale = resolved ? resolved.scale : "Minor";
  const dis = resolved ? "" : " disabled";
  return `<div class="perfField perfKeyField"><span>Key</span><div class="perfKeyPair"><select data-deck-field="keyRoot" aria-label="Key root">${renderKeyRootOptions(p, resolved)}</select><select data-deck-field="keyScale" aria-label="Key scale"${dis}>${renderKeyScaleOptions(selScale)}</select></div></div>`;
}

function renderManualFields(rig: ProjectRig, ui: DeckUiState): string {
  const p = ui.draftPatch;
  const trVal = typeof p.transpose === "number" ? String(p.transpose) : "";
  const trPlaceholder = typeof p.transpose === "object" ? "per-slot map" : "unchanged";
  return `<div class="perfFormGrid"><label class="perfField"><span>Tempo (BPM)</span><input type="number" min="35" max="250" step="1" data-deck-field="tempo" aria-label="Tempo BPM" value="${p.tempo ?? ""}" placeholder="unchanged" /></label><label class="perfField"><span>Transpose (st)</span><input type="number" min="-48" max="48" step="1" data-deck-field="transpose" aria-label="Transpose semitones" value="${trVal}" placeholder="${trPlaceholder}" /></label>${renderKeyField(p)}</div>${renderSlotSelects(rig, p)}${renderKnobEditor(ui)}`;
}

function renderPatchForm(kind: PatchKind, rig: ProjectRig, ui: DeckUiState): string {
  const p = ui.draftPatch;
  const trNames = Object.keys(rig.transitions).sort();
  const isNewState = kind === "state" && !ui.editingName;
  const manualHtml =
    isNewState && ui.captureLive
      ? '<p class="perfFormNote">Captures current BPM, loop, matched Bench slots, patterns, and mixer/macro knobs.</p>'
      : renderManualFields(rig, ui);
  const checked = ui.captureLive ? " checked" : "";
  const captureBox = isNewState
    ? `<label class="perfCheck"><input type="checkbox" data-deck-field="captureLive"${checked} /><span>Capture live stage snapshot</span></label>`
    : "";
  const title = formLabelFor(kind, Boolean(ui.editingName));
  return `<form class="perfForm" data-deck-form="${kind}"><div class="perfFormGrid"><label class="perfField"><span>Name</span><input type="text" maxlength="64" data-deck-field="name" aria-label="${title} name" value="${esc(ui.draftName)}" required /></label><label class="perfField"><span>Transition</span><select data-deck-field="transition" aria-label="Transition profile">${optList(trNames, p.transition ?? "", "(none)")}</select></label><label class="perfField"><span>Fade (s)</span><input type="number" min="0" step="0.05" data-deck-field="fade" aria-label="Fade seconds" value="${p.fade ?? ""}" placeholder="default" /></label><label class="perfField"><span>Quantize</span><select data-deck-field="quantize" aria-label="Quantize">${optList(QUANTIZES, p.quantize ?? "", "(default)")}</select></label></div>${captureBox}${manualHtml}<div class="perfFormActions"><button type="submit" class="primary" data-deck="save-${kind}">Save ${kind}</button><button type="button" class="ghost" data-deck="close-form">Cancel</button></div></form>`;
}

function renderPadCard(
  kind: PatchKind,
  name: string,
  patch: RigPatch,
  active: boolean,
  badge: string
): string {
  const chips = summarizePatch(patch)
    .slice(0, 5)
    .map((t) => `<span class="perfTag">${esc(t)}</span>`)
    .join("");
  const actCls = active ? " active" : "";
  const badgeCls = active ? " on" : "";
  const badgeHtml = badge ? `<span class="perfBadge${badgeCls}">${esc(badge)}</span>` : "";
  const tagsHtml = chips || '<span class="perfTag dim">Baseline</span>';
  return `<div class="perfCard kind-${kind}${actCls}" data-pad-kind="${kind}" data-pad-name="${esc(name)}"><button type="button" class="perfPad${actCls}" data-deck="trigger-${kind}" data-name="${esc(name)}" aria-pressed="${active}"><span class="perfPadTop"><strong>${esc(name)}</strong>${badgeHtml}</span><span class="perfPadTags">${tagsHtml}</span></button><div class="perfCardTools"><button type="button" class="ghost" data-deck="edit-${kind}" data-name="${esc(name)}" aria-label="Edit ${kind} ${esc(name)}">✎</button><button type="button" class="ghost" data-deck="del-${kind}" data-name="${esc(name)}" aria-label="Delete ${kind} ${esc(name)}">×</button></div></div>`;
}

function renderStatesSection(rig: ProjectRig, ui: DeckUiState, sess: PerformSessionView): string {
  const names = Object.keys(rig.states).sort();
  const baseOn = sess.activeState === "$base";
  const baseCls = baseOn ? " active" : "";
  const baseBadge = baseOn ? '<span class="perfBadge on">ACTIVE</span>' : "";
  const basePad = `<div class="perfCard kind-state${baseCls}" data-pad-kind="state" data-pad-name="$base"><button type="button" class="perfPad${baseCls}" data-deck="trigger-state" data-name="$base" aria-pressed="${baseOn}"><span class="perfPadTop"><strong>$base</strong>${baseBadge}</span><span class="perfPadTags"><span class="perfTag dim">Project baseline</span></span></button></div>`;
  const cards = names
    .map((n) =>
      renderPadCard(
        "state",
        n,
        rig.states[n],
        sess.activeState === n,
        sess.activeState === n ? "ACTIVE" : ""
      )
    )
    .join("");
  const open = ui.openForm === "state";
  const form = open ? renderPatchForm("state", rig, ui) : "";
  return `<div class="perfPanel" data-perf-section="states"><div class="perfPanelHead"><div class="perfPanelTitle"><h3>STATES</h3><small>${names.length}</small></div><button type="button" class="${open ? "active" : ""}" data-deck="new-state">+ Capture State</button></div>${form}<div class="perfPadGrid">${basePad}${cards}</div></div>`;
}

function renderCuesLayers(rig: ProjectRig, ui: DeckUiState, sess: PerformSessionView): string {
  const cues = Object.keys(rig.cues).sort();
  const cueCards = cues
    .map((n) => {
      const c = sess.appliedCues.filter((x) => x === n).length;
      return renderPadCard("cue", n, rig.cues[n], c > 0, c > 0 ? `×${c}` : "");
    })
    .join("");
  const layers = Object.keys(rig.layers).sort();
  const layerCards = layers
    .map((n) => {
      const on = sess.activeLayers.includes(n);
      return renderPadCard("layer", n, rig.layers[n], on, on ? "ON" : "OFF");
    })
    .join("");
  const cOpen = ui.openForm === "cue";
  const lOpen = ui.openForm === "layer";
  const cBody =
    cueCards ||
    '<p class="perfEmpty">No cues yet. Create one-shot transitions, swaps, or tempo drops.</p>';
  const lBody =
    layerCards ||
    '<p class="perfEmpty">No layers yet. Layers toggle on and cleanly restore prior values when turned off.</p>';
  const cForm = cOpen ? renderPatchForm("cue", rig, ui) : "";
  const lForm = lOpen ? renderPatchForm("layer", rig, ui) : "";
  return `<div class="perfPanel" data-perf-section="cues"><div class="perfPanelHead"><div class="perfPanelTitle"><h3>CUES</h3><small>${cues.length}</small></div><button type="button" class="${cOpen ? "active" : ""}" data-deck="new-cue">+ New Cue</button></div>${cForm}<div class="perfPadGrid">${cBody}</div></div><div class="perfPanel" data-perf-section="layers"><div class="perfPanelHead"><div class="perfPanelTitle"><h3>LAYERS</h3><small>${layers.length}</small></div><button type="button" class="${lOpen ? "active" : ""}" data-deck="new-layer">+ New Layer</button></div>${lForm}<div class="perfPadGrid">${lBody}</div></div>`;
}

export function renderDeckPanel(
  rig: ProjectRig,
  ui: DeckUiState,
  sess: PerformSessionView,
  extraSections = ""
): string {
  return `<div class="perfDeckStack">${renderStatesSection(rig, ui, sess)}${renderCuesLayers(rig, ui, sess)}${extraSections}</div>`;
}

function loadTrDraft(existing: TransitionProfile | undefined, ui: DeckUiState): void {
  ui.draftTr = existing ? { ...existing } : { quantize: "bar" };
  ui.draftSteps = existing?.steps ? existing.steps.map((s) => ({ ...s, apply: [...s.apply] })) : [];
}

function loadPatchDraft(
  existing: RigPatch | undefined,
  isNewState: boolean,
  ui: DeckUiState
): void {
  ui.captureLive = isNewState;
  ui.draftPatch = existing ? structuredClone(existing) : {};
  ui.draftKnobs = Object.entries(existing?.set ?? {}).map(([address, value]) => ({
    address,
    value,
  }));
}

function openFormFor(
  kind: Exclude<DeckFormKind, null>,
  name: string | null,
  rig: ProjectRig,
  ui: DeckUiState
): void {
  if (!name && ui.openForm === kind && !ui.editingName) {
    ui.openForm = null;
    return;
  }
  ui.openForm = kind;
  ui.editingName = name;
  ui.draftName = name ?? "";
  if (kind === "transition") return loadTrDraft(name ? rig.transitions[name] : undefined, ui);
  loadPatchDraft(name ? rig[SECTION_FOR[kind]][name] : undefined, kind === "state" && !name, ui);
}

function syncDraftFromPanel(panel: HTMLElement, ui: DeckUiState): void {
  if (ui.openForm === "transition") {
    ui.draftName = readField(panel, "data-tr-field", "name");
    const f = readField(panel, "data-tr-field", "fade");
    ui.draftTr = {
      quantize: (readField(panel, "data-tr-field", "quantize") || "bar") as Quantize,
      ...(f ? { fade: Number(f) } : {}),
    };
  } else if (ui.openForm) {
    ui.draftName = readField(panel, "data-deck-field", "name");
    ui.draftPatch = readPatchFromForm(panel, ui.draftPatch, ui.draftKnobs);
  }
}

function addDraftStep(panel: HTMLElement, ui: DeckUiState): void {
  const rawBar = Number(readField(panel, "data-tr-field", "step-bar"));
  if (!Number.isInteger(rawBar) || rawBar < 0) {
    toast("Step bar must be a non-negative integer.");
    return;
  }
  const target = (readField(panel, "data-tr-field", "step-target") || "drums") as TransitionTarget;
  ui.draftSteps.push({ atBar: rawBar, apply: [target] });
}

function handleDraftListAction(
  act: string,
  btn: HTMLElement,
  panel: HTMLElement,
  ui: DeckUiState,
  rerender: () => void
): boolean {
  if (!["add-knob", "rm-knob", "add-step", "rm-step"].includes(act)) return false;
  syncDraftFromPanel(panel, ui);
  if (act === "add-knob") {
    const addr = readField(panel, "data-deck-field", "knob-addr");
    const v = Number(readField(panel, "data-deck-field", "knob-val") || "0.5");
    if (addr && Number.isFinite(v)) {
      ui.draftKnobs = [
        ...ui.draftKnobs.filter((x) => x.address !== addr),
        { address: addr, value: Math.max(0, Math.min(1, v)) },
      ];
    }
  } else if (act === "rm-knob") ui.draftKnobs.splice(Number(btn.dataset.idx), 1);
  else if (act === "add-step") addDraftStep(panel, ui);
  else ui.draftSteps.splice(Number(btn.dataset.idx), 1);
  rerender();
  return true;
}

function dispatchTrigger(act: string, name: string, actions: DeckActions): boolean {
  if (act === "trigger-state") actions.onTriggerState(name);
  else if (act === "trigger-cue") actions.onTriggerCue(name);
  else if (act === "trigger-layer") actions.onToggleLayer(name);
  else return false;
  return true;
}

function handleDeckClick(
  btn: HTMLElement,
  panel: HTMLElement,
  rig: ProjectRig,
  ui: DeckUiState,
  actions: DeckActions,
  rerender: () => void
): void {
  const act = btn.dataset.deck ?? "";
  const name = btn.dataset.name ?? "";
  if (dispatchTrigger(act, name, actions)) return;
  if (act === "close-form") return ((ui.openForm = null), rerender());
  if (handleDraftListAction(act, btn, panel, ui, rerender)) return;
  if (act.startsWith("del-")) {
    return actions.onDelete(act.slice(4) as PatchKind | "transition", name);
  }
  if (act.startsWith("new-") || act.startsWith("edit-")) {
    const kind = act.slice(act.indexOf("-") + 1) as Exclude<DeckFormKind, null>;
    openFormFor(kind, act.startsWith("edit-") ? name : null, rig, ui);
    rerender();
  }
}

export function bindDeckPanel(
  root: HTMLElement,
  rig: ProjectRig,
  ui: DeckUiState,
  actions: DeckActions,
  rerender: () => void
): void {
  const panel = root.querySelector<HTMLElement>(".perfDeckStack");
  if (!panel) return;
  panel.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-deck]");
    if (btn?.tagName === "BUTTON") handleDeckClick(btn, panel, rig, ui, actions, rerender);
  });
  panel.addEventListener("change", (e) => {
    if (e.target instanceof HTMLInputElement && e.target.dataset.deckField === "captureLive") {
      syncDraftFromPanel(panel, ui);
      ui.captureLive = e.target.checked;
      rerender();
    } else if (e.target instanceof HTMLSelectElement && e.target.dataset.deckField === "keyRoot") {
      const scaleEl = queryField(panel, "data-deck-field", "keyScale");
      if (scaleEl) scaleEl.disabled = !e.target.value || e.target.value === "$reset";
    }
  });
  panel.addEventListener("submit", (e) => {
    if (!(e.target instanceof HTMLFormElement)) return;
    e.preventDefault();
    const kind = e.target.dataset.deckForm as Exclude<DeckFormKind, null>;
    if (kind === "transition") {
      const name = readField(e.target, "data-tr-field", "name");
      const f = readField(e.target, "data-tr-field", "fade");
      const profile: TransitionProfile = {
        quantize: (readField(e.target, "data-tr-field", "quantize") || "bar") as Quantize,
        ...(f ? { fade: Number(f) } : {}),
        ...(ui.draftSteps.length
          ? { steps: ui.draftSteps.map((s) => ({ ...s, apply: [...s.apply] })) }
          : {}),
      };
      actions.onSaveTransition(name, profile, ui);
    } else {
      actions.onSavePatch(
        kind,
        readField(e.target, "data-deck-field", "name"),
        readPatchFromForm(e.target, ui.draftPatch, ui.draftKnobs),
        ui
      );
    }
  });
}
