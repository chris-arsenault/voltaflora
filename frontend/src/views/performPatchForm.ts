import type { FxBus, Quantize } from "../engine/synthTypes";
import { instrumentCount } from "../library/multiInstrument";
import * as diff from "../rig/diff";
import type { RigPatch } from "../rig/model";
import {
  formatKeyText,
  normalizeKeySpec,
  type KeySpec,
  type ResolvedKey,
} from "../sequencing/keyMap";
import { studioState } from "../editor/state";

export function queryField(root: ParentNode, attr: string, name: string) {
  return root.querySelector<HTMLInputElement | HTMLSelectElement>(`[${attr}="${name}"]`);
}

export function readField(root: ParentNode, attr: string, name: string): string {
  return queryField(root, attr, name)?.value.trim() ?? "";
}

const pushRef = (tags: string[], label: string, ref?: string) => {
  if (ref && ref !== "$base") tags.push(`${label}: ${ref}`);
};

function summarizeMedia(p: RigPatch, tags: string[]): void {
  pushRef(tags, "Seq", p.sequence);
  for (const [slot, val] of Object.entries(p.inst ?? {})) pushRef(tags, `I${slot}`, val?.patch);
  for (const [bus, id] of Object.entries(p.fx ?? {})) pushRef(tags, `FX ${bus}`, id);
  pushRef(tags, "Beat", p.drums?.beat);
  pushRef(tags, "Kit", p.drums?.kit);
}

function pushMetaTags(p: RigPatch, tags: string[]): void {
  const n = Object.keys(p.set ?? {}).length;
  if (n) tags.push(`${n} knob${n === 1 ? "" : "s"}`);
  if (p.transition) tags.push(`tr: ${p.transition}`);
  else if (p.fade !== undefined) tags.push(`fade ${p.fade}s`);
}

export function isGlobalKeySpec(key: RigPatch["key"]): key is KeySpec {
  return (
    typeof key === "object" &&
    key !== null &&
    !Array.isArray(key) &&
    (Object.hasOwn(key, "root") || Object.hasOwn(key, "scale"))
  );
}

export function isPerSlotKeyMap(key: RigPatch["key"]): boolean {
  return (
    typeof key === "object" &&
    key !== null &&
    !Array.isArray(key) &&
    !isGlobalKeySpec(key) &&
    Object.keys(key).length > 0
  );
}

export function tryNormalizeKey(key: RigPatch["key"]): ResolvedKey | null {
  if (!isGlobalKeySpec(key)) return null;
  try {
    return normalizeKeySpec(key);
  } catch {
    return null;
  }
}

function summarizeKey(key: RigPatch["key"]): string | null {
  if (key === undefined) return null;
  if (key === null) return "Key: reset";
  const resolved = tryNormalizeKey(key);
  if (resolved) return formatKeyText(resolved);
  return isPerSlotKeyMap(key) ? "Key (per-slot)" : null;
}

export function summarizePatch(p: RigPatch): string[] {
  const tags: string[] = [];
  if (p.tempo !== undefined) tags.push(`${p.tempo} BPM`);
  const keyTag = summarizeKey(p.key);
  if (keyTag) tags.push(keyTag);
  if (typeof p.transpose === "number" && p.transpose !== 0) {
    tags.push(`${p.transpose > 0 ? "+" : ""}${p.transpose} st`);
  }
  if (Array.isArray(p.loop)) tags.push(`Loop ${p.loop[0]}–${p.loop[1]}`);
  summarizeMedia(p, tags);
  pushMetaTags(p, tags);
  return tags;
}

function mergeInstSlots(form: ParentNode, out: RigPatch): void {
  for (const slot of diff.slotsOf(instrumentCount(studioState.g))) {
    const el = queryField(form, "data-deck-field", `inst${slot}Patch`);
    if (!el) continue;
    const v = el.value.trim();
    if (v) {
      out.inst ??= {};
      out.inst[slot] = { ...out.inst[slot], patch: v };
    } else if (out.inst?.[slot]) {
      delete out.inst[slot]!.patch;
      if (!Object.keys(out.inst[slot]!).length) delete out.inst[slot];
    }
  }
  if (out.inst && !Object.keys(out.inst).length) delete out.inst;
}

function mergeFxSlots(form: ParentNode, out: RigPatch): void {
  for (const bus of diff.FX_BUSES) {
    const el = queryField(form, "data-deck-field", `fx${bus}`);
    if (!el) continue;
    const val = el.value.trim();
    if (val) {
      const fx = out.fx ?? {};
      fx[bus as FxBus] = val;
      out.fx = fx;
    } else if (out.fx) {
      delete out.fx[bus as FxBus];
    }
  }
  if (out.fx && !Object.keys(out.fx).length) delete out.fx;
}

function mergeDrumsSlots(form: ParentNode, out: RigPatch): void {
  for (const [f, key] of [
    ["drumsBeat", "beat"],
    ["drumsKit", "kit"],
  ] as const) {
    const el = queryField(form, "data-deck-field", f);
    if (!el) continue;
    const val = el.value.trim();
    if (val) {
      const drums = out.drums ?? {};
      drums[key] = val;
      out.drums = drums;
    } else if (out.drums) {
      delete out.drums[key];
    }
  }
  if (out.drums && !Object.keys(out.drums).length) delete out.drums;
}

function mergeTimingFields(form: ParentNode, out: RigPatch): void {
  const tr = readField(form, "data-deck-field", "transition");
  if (tr) out.transition = tr;
  else delete out.transition;
  const fade = readField(form, "data-deck-field", "fade");
  if (fade) out.fade = Number(fade);
  else delete out.fade;
  const quant = readField(form, "data-deck-field", "quantize");
  if (quant) out.quantize = quant as Quantize;
  else delete out.quantize;
  const tempoEl = queryField(form, "data-deck-field", "tempo");
  if (tempoEl) {
    if (tempoEl.value.trim()) out.tempo = Number(tempoEl.value.trim());
    else delete out.tempo;
  }
  const tpEl = queryField(form, "data-deck-field", "transpose");
  if (tpEl) {
    if (tpEl.value.trim()) out.transpose = Number(tpEl.value.trim());
    else if (typeof out.transpose === "number") delete out.transpose;
  }
}

function mergeKeyField(form: ParentNode, out: RigPatch): void {
  const rootEl = queryField(form, "data-deck-field", "keyRoot");
  if (!rootEl) return;
  const rootVal = rootEl.value.trim();
  if (!rootVal) {
    if (!isPerSlotKeyMap(out.key)) delete out.key;
    return;
  }
  if (rootVal === "$reset") {
    out.key = null;
    return;
  }
  const scale = readField(form, "data-deck-field", "keyScale") || "Minor";
  out.key = { root: Number(rootVal), scale };
}

export function readPatchFromForm(
  form: ParentNode,
  draftPatch: RigPatch,
  draftKnobs: ReadonlyArray<{ address: string; value: number }>
): RigPatch {
  const out: RigPatch = structuredClone(draftPatch);
  mergeTimingFields(form, out);
  mergeKeyField(form, out);
  mergeInstSlots(form, out);
  mergeFxSlots(form, out);
  mergeDrumsSlots(form, out);
  const seqEl = queryField(form, "data-deck-field", "sequence");
  if (seqEl) {
    if (seqEl.value.trim()) out.sequence = seqEl.value.trim();
    else delete out.sequence;
  }
  if (queryField(form, "data-deck-field", "knob-addr")) {
    if (draftKnobs.length) {
      out.set = Object.fromEntries(
        draftKnobs.map((k) => [k.address, Math.max(0, Math.min(1, k.value))])
      );
    } else delete out.set;
  }
  return out;
}
