import { describe } from "../documents/recipe";
import type { Session } from "../engine/model";
import type { Quantize } from "../engine/synthTypes";
import { extractInstrument } from "../library/instrumentRack";
import { instrumentAt, instrumentCount } from "../library/multiInstrument";
import { toPublicLoop } from "../rig/baseline";
import * as diff from "../rig/diff";
import {
  assertRigName,
  TRANSITION_TARGETS,
  type BenchKind,
  type ProjectRig,
  type RigPatch,
  type TransitionProfile,
} from "../rig/model";
import { esc, main, toast } from "../editor/dom";
import { studioState } from "../editor/state";
import { bindBenchPanel, createBenchUiState, renderBenchPanel } from "./performBench";
import {
  bindDeckPanel,
  createDeckUiState,
  optList,
  renderDeckPanel,
  SECTION_FOR,
  type DeckActions,
  type DeckUiState,
  type PatchKind,
} from "./performDeck";
import {
  clearDeletedBenchFromLive,
  getPerformSession,
  getPerformSnapshot,
  getRig,
  hotSwapBenchItem,
  listControllableKnobs,
  mutateRig,
  onPerformReset,
  renamePerformTracking,
  setPerformDefaults,
  toggleLayer,
  triggerCue,
  triggerState,
} from "./performLive";

const QUANTIZES: readonly Quantize[] = ["immediate", "beat", "bar", "loop"];
let benchUi = createBenchUiState();
let deckUi = createDeckUiState();

onPerformReset(() => {
  benchUi = createBenchUiState();
  deckUi = createDeckUiState();
});

const stripHeader = (text: string) =>
  text.replace(/\r\n/g, "\n").trim().split("\n").slice(1).join("\n").trim();

function matchBenchId(
  kind: BenchKind,
  tracked: string | null | undefined,
  serialized: string,
  rig: ProjectRig
): string {
  if (tracked && tracked !== "$base" && Object.hasOwn(rig.bench[kind], tracked)) return tracked;
  const body = stripHeader(serialized);
  for (const [id, doc] of Object.entries(rig.bench[kind])) {
    if (stripHeader(doc) === body) return id;
  }
  return "$base";
}

function collectStageKnobs(baseKnobs: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { address, value } of listControllableKnobs()) {
    const isStrip =
      address.startsWith("strips.") || address.startsWith("master.") || address.startsWith("macro");
    const prev = baseKnobs[address];
    if (isStrip || (typeof prev === "number" && Math.abs(value - prev) > 1e-3)) {
      out[address] = Math.max(0, Math.min(1, value));
    }
  }
  return out;
}

function captureStageKey(live: diff.RigStageState, count: number): RigPatch["key"] {
  const slots = diff.slotsOf(count);
  const keys = slots.map((s) => live.key[s] ?? null);
  if (!keys.some((k) => k !== null)) return undefined;
  const first = keys[0];
  if (first && keys.every((k) => k !== null && k.root === first.root && k.scale === first.scale)) {
    return { root: first.root, scale: first.scale };
  }
  return Object.fromEntries(
    slots.map((s, i) => [s, keys[i] ? { root: keys[i]!.root, scale: keys[i]!.scale } : null])
  ) as NonNullable<RigPatch["key"]>;
}

function captureCurrentStage(
  rig: ProjectRig,
  meta: Pick<RigPatch, "transition" | "fade" | "quantize">
): RigPatch {
  const g = studioState.g;
  const { live, baseKnobs } = getPerformSnapshot();
  const inst: NonNullable<RigPatch["inst"]> = {};
  for (const slot of diff.slotsOf(instrumentCount(g))) {
    const idx = slot - 1;
    const tr = instrumentAt(g, idx);
    inst[slot] = {
      patch: matchBenchId(
        "patch",
        live.inst[slot]?.patch,
        describe(extractInstrument(g, idx) as Session, "patch"),
        rig
      ),
      notes: matchBenchId(
        "notes",
        live.inst[slot]?.notes,
        describe(g, "notes", undefined, null, "A", idx),
        rig
      ),
      ...(tr.patterns?.order ? { pattern: [...tr.patterns.order] } : {}),
    };
  }
  const fx = Object.fromEntries(
    diff.FX_BUSES.map((bus) => [
      bus,
      matchBenchId(
        "fx",
        live.fx[bus],
        describe(g, "fx", undefined, null, "A", 0, { kind: "send", bus }),
        rig
      ),
    ])
  ) as NonNullable<RigPatch["fx"]>;
  const captured: RigPatch = {
    ...meta,
    tempo: g.bpm,
    loop: toPublicLoop(g.loop),
    sequence: matchBenchId("sketch", live.sequence, describe(g, "sketch"), rig),
    inst,
    drums: {
      beat: matchBenchId("drums", live.drums.beat, describe(g, "drums"), rig),
      kit: matchBenchId("kit", live.drums.kit, describe(g, "kit"), rig),
      ...(g.drumPatterns?.order ? { pattern: [...g.drumPatterns.order] } : {}),
    },
    fx,
    set: collectStageKnobs(baseKnobs),
  };
  const capturedKey = captureStageKey(live, instrumentCount(g));
  if (capturedKey !== undefined) captured.key = capturedKey;
  if (Object.values(live.transpose).some((v) => (v ?? 0) !== 0)) {
    captured.transpose = { ...live.transpose };
  }
  return captured;
}

function saveTransitionEntry(name: string, profile: TransitionProfile, ui: DeckUiState): void {
  const existing = getRig().transitions;
  if (ui.editingName !== name && Object.hasOwn(existing, name)) {
    toast(`A transition named "${name}" already exists.`);
    return;
  }
  const ok = mutateRig((r) => {
    assertRigName(name, "transition");
    if (ui.editingName && ui.editingName !== name) {
      delete r.transitions[ui.editingName];
      for (const sec of ["states", "cues", "layers"] as const) {
        for (const p of Object.values(r[sec])) {
          if (p.transition === ui.editingName) p.transition = name;
        }
      }
    }
    r.transitions[name] = profile;
  });
  if (!ok) return;
  ui.openForm = null;
  toast(`Saved transition "${name}"`);
}

function resolvePatchForSave(kind: PatchKind, raw: RigPatch, ui: DeckUiState): RigPatch {
  if (kind !== "state" || ui.editingName || !ui.captureLive) return raw;
  const meta: Pick<RigPatch, "transition" | "fade" | "quantize"> = {};
  if (raw.transition) meta.transition = raw.transition;
  if (raw.fade !== undefined) meta.fade = raw.fade;
  if (raw.quantize) meta.quantize = raw.quantize;
  return captureCurrentStage(getRig(), meta);
}

function savePatchEntry(kind: PatchKind, name: string, raw: RigPatch, ui: DeckUiState): void {
  if (kind === "state" && name === "$base") {
    toast('State name "$base" is reserved for the project baseline.');
    return;
  }
  const sec = SECTION_FOR[kind];
  if (ui.editingName !== name && Object.hasOwn(getRig()[sec], name)) {
    toast(`A ${kind} named "${name}" already exists.`);
    return;
  }
  const patch = resolvePatchForSave(kind, raw, ui);
  const ok = mutateRig((r) => {
    assertRigName(name, kind);
    if (ui.editingName && ui.editingName !== name) delete r[sec][ui.editingName];
    r[sec][name] = patch;
  });
  if (!ok) return;
  if (ui.editingName && ui.editingName !== name) {
    renamePerformTracking(sec, ui.editingName, name);
  }
  ui.openForm = null;
  toast(`Saved ${kind} "${name}"`);
}

function deleteDeckEntry(kind: PatchKind | "transition", name: string): void {
  const ok = mutateRig((r) => {
    if (kind === "transition") delete r.transitions[name];
    else delete r[SECTION_FOR[kind]][name];
  });
  if (ok) toast(`Deleted ${kind} "${name}"`);
}

const deckActions: DeckActions = {
  onTriggerState: (name) => void triggerState(name),
  onTriggerCue: (name) => void triggerCue(name),
  onToggleLayer: (name) => void toggleLayer(name),
  onDelete: deleteDeckEntry,
  onSavePatch: savePatchEntry,
  onSaveTransition: saveTransitionEntry,
};

function renderStatusStrip(): string {
  const sess = getPerformSession();
  const g = studioState.g;
  const stateLabel = sess.activeState ?? "$base";
  const layerLabel = sess.activeLayers.length ? sess.activeLayers.join(", ") : "None";
  const qOpts = QUANTIZES.map((q) => {
    const sel = q === sess.defaultQuantize ? " selected" : "";
    return `<option value="${q}"${sel}>${q}</option>`;
  }).join("");
  const showReset =
    (Boolean(sess.activeState) && sess.activeState !== "$base") ||
    sess.appliedCues.length > 0 ||
    sess.activeLayers.length > 0;
  const resetBtn = showReset
    ? '<button type="button" class="ghost" data-perf-reset="base">Reset to $base</button>'
    : "";
  return `<div class="perfStatus" data-perf-status>
    <div class="perfStatusGroup">
      <span class="perfStat"><small>STATE</small><strong data-perf-active-state>${esc(stateLabel)}</strong></span>
      <span class="perfStat"><small>LAYERS</small><strong data-perf-active-layers>${esc(layerLabel)}</strong></span>
      <span class="perfStat"><small>STAGE</small><strong>${g.bpm} BPM · ${g.bars}b · ${instrumentCount(g)} inst</strong></span>
      ${resetBtn}
    </div>
    <div class="perfSwapDefaults">
      <label class="perfMiniField"><span>Swap fade (s)</span><input type="number" min="0" max="16" step="0.05" value="${sess.defaultFade}" data-perf-global="fade" aria-label="Swap fade seconds" /></label>
      <label class="perfMiniField"><span>Quantize</span><select data-perf-global="quantize" aria-label="Swap quantize">${qOpts}</select></label>
    </div>
  </div>`;
}

function renderTransitionForm(ui: DeckUiState): string {
  const tr = ui.draftTr;
  const stepsHtml = ui.draftSteps
    .map(
      (s, i) =>
        `<span class="perfChip"><code>bar ${s.atBar}: ${s.apply.join(",")}</code><button type="button" class="ghost perfChipRm" data-deck="rm-step" data-idx="${i}" aria-label="Remove step ${i + 1}">×</button></span>`
    )
    .join("");
  return `<form class="perfForm" data-deck-form="transition"><div class="perfFormGrid"><label class="perfField"><span>Name</span><input type="text" maxlength="64" data-tr-field="name" aria-label="Transition name" value="${esc(ui.draftName)}" required /></label><label class="perfField"><span>Fade (s)</span><input type="number" min="0" step="0.05" data-tr-field="fade" aria-label="Transition fade" value="${tr.fade ?? ""}" placeholder="default" /></label><label class="perfField"><span>Quantize</span><select data-tr-field="quantize" aria-label="Transition quantize">${optList(QUANTIZES, tr.quantize ?? "bar")}</select></label></div><div class="perfSubBlock"><div class="perfSubHead"><span>Multi-bar steps (optional)</span></div><div class="perfInlineRow"><input type="number" min="0" max="64" step="1" value="0" data-tr-field="step-bar" aria-label="Step bar" /><select data-tr-field="step-target" aria-label="Step target">${optList(TRANSITION_TARGETS, "drums")}</select><button type="button" data-deck="add-step">+ Add step</button></div><div class="perfChips">${stepsHtml}</div></div><div class="perfFormActions"><button type="submit" class="primary" data-deck="save-transition">Save transition</button><button type="button" class="ghost" data-deck="close-form">Cancel</button></div></form>`;
}

function renderTrCard(name: string, t: TransitionProfile): string {
  const parts: string[] = [];
  if (t.fade !== undefined) parts.push(`fade ${t.fade}s`);
  if (t.quantize) parts.push(`q: ${t.quantize}`);
  if (t.steps?.length) parts.push(`${t.steps.length} step${t.steps.length === 1 ? "" : "s"}`);
  const tags = parts.map((x) => `<span class="perfTag">${esc(x)}</span>`).join("");
  return `<div class="trCard" data-tr-name="${esc(name)}"><div class="trCardInfo"><strong>${esc(name)}</strong><span class="perfPadTags">${tags}</span></div><div class="perfCardTools"><button type="button" class="ghost" data-deck="edit-transition" data-name="${esc(name)}" aria-label="Edit transition ${esc(name)}">✎</button><button type="button" class="ghost" data-deck="del-transition" data-name="${esc(name)}" aria-label="Delete transition ${esc(name)}">×</button></div></div>`;
}

function renderTransitionsSection(rig: ProjectRig, ui: DeckUiState): string {
  const names = Object.keys(rig.transitions).sort();
  const body =
    names.map((n) => renderTrCard(n, rig.transitions[n])).join("") ||
    '<p class="perfEmpty">No transition profiles yet. Define reusable fades, quantize rules, and multi-bar steps.</p>';
  const open = ui.openForm === "transition";
  const form = open ? renderTransitionForm(ui) : "";
  const cls = open ? "active" : "";
  return `<div class="perfPanel" data-perf-section="transitions"><div class="perfPanelHead"><div class="perfPanelTitle"><h3>TRANSITIONS</h3><small>${names.length}</small></div><button type="button" class="${cls}" data-deck="new-transition">+ New Transition</button></div>${form}<div class="trList">${body}</div></div>`;
}

export function perform(): void {
  const sess = getPerformSession();
  const rig = getRig();
  const transitionsHtml = renderTransitionsSection(rig, deckUi);
  main.innerHTML = `<div class="performView">${renderStatusStrip()}<div class="perfGrid"><div class="perfBenchCol">${renderBenchPanel(rig, benchUi)}</div><div class="perfDeckCol">${renderDeckPanel(rig, deckUi, sess, transitionsHtml)}</div></div></div>`;
  const view = (main as HTMLElement).querySelector<HTMLElement>(".performView");
  if (!view) return;
  const rerender = () => perform();
  view.querySelector('[data-perf-reset="base"]')?.addEventListener("click", () => {
    triggerState("$base");
  });
  view.addEventListener("change", (e) => {
    const el = e.target;
    if (el instanceof HTMLInputElement && el.dataset.perfGlobal === "fade") {
      setPerformDefaults(Number(el.value), getPerformSession().defaultQuantize);
    } else if (el instanceof HTMLSelectElement && el.dataset.perfGlobal === "quantize") {
      setPerformDefaults(getPerformSession().defaultFade, el.value as Quantize);
    }
  });
  bindBenchPanel(
    view,
    benchUi,
    { mutateRig, hotSwap: hotSwapBenchItem, onDeleteBench: clearDeletedBenchFromLive },
    rerender
  );
  bindDeckPanel(view, rig, deckUi, deckActions, rerender);
}
