import { blankRack, nameOf, prepare } from "../documents/documents";
import { describe, readDocument } from "../documents/recipe";
import type { Session } from "../engine/model";
import type { FxBus } from "../engine/synthTypes";
import { extractInstrument } from "../library/instrumentRack";
import { instrumentAt, instrumentCount } from "../library/multiInstrument";
import * as diff from "../rig/diff";
import { assertRigName, BENCH_KINDS, type BenchKind, type ProjectRig } from "../rig/model";
import { esc, toast } from "../editor/dom";
import { starterSession } from "../editor/starter";
import { studioState } from "../editor/state";

export type BenchUiState = {
  mode: "none" | "stash" | "import";
  slotKey: string;
  stashId: string;
  importId: string;
  importText: string;
  targets: Record<string, string>;
};
export type BenchPanelApi = {
  mutateRig: (fn: (rig: ProjectRig) => void) => boolean;
  hotSwap: (kind: BenchKind, id: string, targetKey: string) => boolean;
  onDeleteBench: (kind: BenchKind, id: string) => void;
};
type StageSlot = { key: string; label: string; kind: BenchKind; suggestedId: string };

const BENCH_KIND_SET = new Set<string>(BENCH_KINDS);
const TOGGLE_ACTS = new Set(["toggle-stash", "toggle-import", "close-form"]);
const KIND_LABELS: Record<BenchKind, string> = {
  patch: "Patches",
  fx: "Effects",
  drums: "Drum Beats",
  kit: "Drum Kits",
  notes: "Notes",
  sketch: "Sequences",
};
const FIXED_SLOTS: Record<string, BenchKind> = {
  "drums:beat": "drums",
  "drums:kit": "kit",
  "sequence:sketch": "sketch",
};

const optHtml = (list: ReadonlyArray<{ key: string; label: string }>, sel: string) =>
  list
    .map(
      (o) =>
        `<option value="${esc(o.key)}"${o.key === sel ? " selected" : ""}>${esc(o.label)}</option>`
    )
    .join("");
const slotOpt = (key: string, label: string, kind: BenchKind, suggestedId: string): StageSlot => ({
  key,
  label,
  kind,
  suggestedId,
});

export const createBenchUiState = (): BenchUiState => ({
  mode: "none",
  slotKey: "inst1:patch",
  stashId: "",
  importId: "",
  importText: "",
  targets: {},
});

function listStageSlots(): StageSlot[] {
  const g = studioState.g;
  const inst = diff.slotsOf(instrumentCount(g)).flatMap((slot) => {
    const tr = instrumentAt(g, slot - 1);
    const p = tr.name || `Inst ${slot}`;
    const n = nameOf(tr, "notes");
    return [
      slotOpt(`inst${slot}:patch`, `Inst ${slot} · Patch (${p})`, "patch", p),
      slotOpt(`inst${slot}:notes`, `Inst ${slot} · Notes (${n})`, "notes", n),
    ];
  });
  const fx = diff.FX_BUSES.map((bus) => {
    const name = nameOf(g, "fx", { kind: "send", bus });
    return slotOpt(`fx:${bus}`, `Send ${bus} · FX (${name})`, "fx", name);
  });
  return [
    ...inst,
    ...fx,
    slotOpt("drums:beat", "Drums · Beat", "drums", nameOf(g, "drums")),
    slotOpt("drums:kit", "Drums · Kit", "kit", nameOf(g, "kit")),
    slotOpt("sequence:sketch", "Sequence", "sketch", nameOf(g, "sketch")),
  ];
}

function listSwapTargets(kind: BenchKind): Array<{ key: string; label: string }> {
  if (kind === "patch" || kind === "notes") {
    return diff
      .slotsOf(instrumentCount(studioState.g))
      .map((s) => ({ key: `inst${s}`, label: `Inst ${s}` }));
  }
  if (kind === "fx") return diff.FX_BUSES.map((b) => ({ key: `fx${b}`, label: `Send ${b}` }));
  if (kind === "sketch") return [{ key: "sequence", label: "Sequence" }];
  return [{ key: kind, label: kind === "kit" ? "Kit" : "Drums" }];
}

function slotKindOf(slotKey: string): BenchKind {
  const inst = /^inst([1-4]):(patch|notes)$/.exec(slotKey);
  if (inst) return inst[2] as "patch" | "notes";
  if (/^fx:([ABC])$/.test(slotKey)) return "fx";
  const fixed = FIXED_SLOTS[slotKey];
  if (!fixed) throw Error(`Unknown stage slot "${slotKey}"`);
  return fixed;
}

function serializeStageSlot(g: Session, slotKey: string, id: string): [BenchKind, string] {
  const inst = /^inst([1-4]):(patch|notes)$/.exec(slotKey);
  if (inst) {
    const idx = Number(inst[1]) - 1;
    if (inst[2] === "patch") {
      return ["patch", describe(extractInstrument(g, idx) as Session, "patch", id)];
    }
    return ["notes", describe(g, "notes", id, null, "A", idx)];
  }
  const fx = /^fx:([ABC])$/.exec(slotKey);
  if (fx) return ["fx", describe(g, "fx", id, null, "A", 0, { kind: "send", bus: fx[1] as FxBus })];
  const kind = slotKindOf(slotKey);
  return [kind, describe(g, kind, id)];
}

function stashStageSlot(slotKey: string, rawId: string, api: BenchPanelApi): boolean {
  const id = rawId.trim();
  const ok = api.mutateRig((rig) => {
    const kind = slotKindOf(slotKey);
    assertRigName(id, `bench ${kind}`);
    const [, text] = serializeStageSlot(studioState.g, slotKey, id);
    rig.bench[kind][id] = text;
  });
  if (ok) toast(`Stashed "${id}" to Bench`);
  return ok;
}

function normalizeBenchImport(
  kind: BenchKind,
  parsed: Record<string, unknown>,
  id: string
): string {
  if (kind === "patch") {
    const staged = prepare(starterSession(), parsed, null, "A", null, 0);
    return describe(extractInstrument(staged.g, 0) as Session, "patch", id);
  }
  if (kind === "fx") {
    const fxTarget = { kind: "send" as const, bus: "A" as const };
    const staged = prepare(starterSession(), parsed, null, "A", null, null, fxTarget);
    return describe(staged.g, "fx", id, null, "A", 0, fxTarget);
  }
  const staged = prepare(blankRack(), parsed);
  return describe(staged.g, kind, id);
}

function importTextToBench(rawText: string, customId: string, api: BenchPanelApi): boolean {
  if (!rawText.trim()) return (toast("Paste Voltaflora text first."), false);
  try {
    const parsed = readDocument(rawText.trim()) as Record<string, unknown>;
    const rawKind = String(parsed.kind ?? "");
    if (!BENCH_KIND_SET.has(rawKind)) {
      throw Error("Bench accepts patch, fx, notes, drums, sketch, or kit documents.");
    }
    const kind = rawKind as BenchKind;
    const id = (customId.trim() || String(parsed.name ?? "")).trim();
    assertRigName(id, `bench ${kind}`);
    const normalized = normalizeBenchImport(kind, parsed, id);
    const ok = api.mutateRig((rig) => {
      rig.bench[kind][id] = normalized;
    });
    if (ok) toast(`Imported ${kind} "${id}" into Bench`);
    return ok;
  } catch (err: unknown) {
    toast(err instanceof Error ? err.message : String(err));
    return false;
  }
}

function renderBenchForm(ui: BenchUiState): string {
  if (ui.mode === "none") return "";
  if (ui.mode === "stash") {
    const slots = listStageSlots();
    const active = slots.find((s) => s.key === ui.slotKey) ?? slots[0];
    return `<form class="perfForm" data-bench-form="stash"><label class="perfField"><span>Stage slot</span><select data-bench="slot" aria-label="Stage slot">${optHtml(slots, active.key)}</select></label><label class="perfField"><span>Bench ID</span><input type="text" maxlength="64" data-bench="stash-id" aria-label="Bench ID" value="${esc(ui.stashId || active.suggestedId)}" required /></label><div class="perfFormActions"><button type="submit" class="primary" data-bench="stash-submit">Stash to Bench</button><button type="button" class="ghost" data-bench="close-form">Cancel</button></div></form>`;
  }
  return `<form class="perfForm" data-bench-form="import"><label class="perfField"><span>Bench ID (optional)</span><input type="text" maxlength="64" data-bench="import-id" aria-label="Import bench ID" value="${esc(ui.importId)}" placeholder="Auto from document header" /></label><label class="perfField"><span>Voltaflora 1 document</span><textarea rows="5" data-bench="import-text" aria-label="Voltaflora document text" placeholder='Voltaflora patch 1 "Warm Lead"...'>${esc(ui.importText)}</textarea></label><div class="perfFormActions"><button type="submit" class="primary" data-bench="import-submit">Import to Bench</button><button type="button" class="ghost" data-bench="close-form">Cancel</button></div></form>`;
}

function renderBenchCard(kind: BenchKind, id: string, ui: BenchUiState): string {
  const targets = listSwapTargets(kind);
  const chosen = targets.some((t) => t.key === ui.targets[`${kind}:${id}`])
    ? ui.targets[`${kind}:${id}`]
    : targets[0].key;
  const targetCtl =
    targets.length > 1
      ? `<select class="benchTarget" data-bench="target" data-kind="${kind}" data-id="${esc(id)}" aria-label="Swap target for ${esc(id)}">${optHtml(targets, chosen)}</select>`
      : `<span class="benchTargetTag">${esc(targets[0].label)}</span>`;
  return `<div class="benchCard kind-${kind}" data-bench-card="${kind}" data-bench-id="${esc(id)}"><div class="benchCardHead"><span class="benchKindBadge kind-${kind}">${kind.toUpperCase()}</span><strong class="benchCardName">${esc(id)}</strong></div><div class="benchCardActions">${targetCtl}<button type="button" class="benchSwapBtn" data-bench="swap" data-kind="${kind}" data-id="${esc(id)}" data-target="${chosen}">Swap</button><button type="button" class="ghost benchDelBtn" data-bench="delete" data-kind="${kind}" data-id="${esc(id)}" aria-label="Delete ${esc(id)}">×</button></div></div>`;
}

export function renderBenchPanel(rig: ProjectRig, ui: BenchUiState): string {
  const total = BENCH_KINDS.reduce((sum, k) => sum + Object.keys(rig.bench[k]).length, 0);
  const groups = BENCH_KINDS.map((kind) => {
    const ids = Object.keys(rig.bench[kind]).sort();
    if (!ids.length) return "";
    const cards = ids.map((id) => renderBenchCard(kind, id, ui)).join("");
    return `<div class="benchGroup" data-bench-group="${kind}"><div class="benchGroupHead"><span>${KIND_LABELS[kind]}</span><small>${ids.length}</small></div><div class="benchCards">${cards}</div></div>`;
  }).join("");
  const body =
    groups ||
    '<p class="perfEmpty">Bench is empty. Stash live slots or import Voltaflora text to hot-swap during performance.</p>';
  const sCls = ui.mode === "stash" ? "active" : "";
  const iCls = ui.mode === "import" ? "active" : "";
  return `<div class="perfPanel perfBenchPanel" data-perf-section="bench"><div class="perfPanelHead"><div class="perfPanelTitle"><h3>BENCH</h3><small>${total} item${total === 1 ? "" : "s"}</small></div><div class="perfHeadActions"><button type="button" class="${sCls}" data-bench="toggle-stash">+ Stash Stage</button><button type="button" class="${iCls}" data-bench="toggle-import">+ Import</button></div></div>${renderBenchForm(ui)}<div class="benchList">${body}</div></div>`;
}

function toggleBenchMode(act: string, ui: BenchUiState, rerender: () => void): void {
  if (act === "toggle-stash") {
    ui.mode = ui.mode === "stash" ? "none" : "stash";
    ui.stashId = listStageSlots().find((s) => s.key === ui.slotKey)?.suggestedId ?? "";
  } else ui.mode = act === "toggle-import" && ui.mode !== "import" ? "import" : "none";
  rerender();
}

function handleBenchAction(
  btn: HTMLElement,
  ui: BenchUiState,
  api: BenchPanelApi,
  rerender: () => void
): void {
  const act = btn.dataset.bench ?? "";
  if (TOGGLE_ACTS.has(act)) return toggleBenchMode(act, ui, rerender);
  const kind = btn.dataset.kind as BenchKind;
  const id = btn.dataset.id ?? "";
  if (act === "swap") {
    api.hotSwap(kind, id, ui.targets[`${kind}:${id}`] ?? btn.dataset.target ?? "inst1");
  } else if (act === "delete") {
    if (api.mutateRig((rig) => delete rig.bench[kind][id])) {
      api.onDeleteBench(kind, id);
      toast(`Removed "${id}" from Bench`);
    }
  }
}

function submitBenchForm(form: HTMLFormElement, ui: BenchUiState, api: BenchPanelApi): void {
  const val = (sel: string) =>
    form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(sel)?.value ??
    "";
  if (form.dataset.benchForm === "stash") {
    if (
      stashStageSlot(val('[data-bench="slot"]') || ui.slotKey, val('[data-bench="stash-id"]'), api)
    ) {
      ui.mode = "none";
      ui.stashId = "";
    }
  } else if (
    importTextToBench(val('[data-bench="import-text"]'), val('[data-bench="import-id"]'), api)
  ) {
    ui.mode = "none";
    ui.importId = ui.importText = "";
  }
}

export function bindBenchPanel(
  root: HTMLElement,
  ui: BenchUiState,
  api: BenchPanelApi,
  rerender: () => void
): void {
  const panel = root.querySelector<HTMLElement>(".perfBenchPanel");
  if (!panel) return;
  panel.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-bench]");
    if (btn?.tagName === "BUTTON") handleBenchAction(btn, ui, api, rerender);
  });
  panel.addEventListener("change", (e) => {
    if (!(e.target instanceof HTMLSelectElement)) return;
    if (e.target.dataset.bench === "target") {
      ui.targets[`${e.target.dataset.kind}:${e.target.dataset.id}`] = e.target.value;
      return;
    }
    if (e.target.dataset.bench !== "slot") return;
    ui.slotKey = e.target.value;
    ui.stashId = listStageSlots().find((s) => s.key === ui.slotKey)?.suggestedId ?? "";
    const idInput = panel.querySelector<HTMLInputElement>('[data-bench="stash-id"]');
    if (idInput) idInput.value = ui.stashId;
  });
  panel.addEventListener("submit", (e) => {
    if (!(e.target instanceof HTMLFormElement)) return;
    e.preventDefault();
    submitBenchForm(e.target, ui, api);
  });
}
