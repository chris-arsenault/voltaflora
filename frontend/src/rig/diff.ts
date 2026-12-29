import type { FxBus, InstrumentSlot } from "../engine/synthTypes";
import { keysEqual, normalizeKeySpec, type KeySpec, type ResolvedKey } from "../sequencing/keyMap";
import {
  buildDefaultKnobs,
  cloneLoop,
  clonePattern,
  createBaseStage,
  FX_BUSES,
  fxKnobs,
  slotKnobs,
  slotsOf,
  type KnobOwner,
  type LoopSpec,
  type PatternSpec,
  type RigContext,
  type RigStageState,
} from "./baseline";
import type { RigPatch } from "./model";

export * from "./baseline";

export const KNOB_EPSILON = 1e-6;

export type DiffAction =
  | { kind: "sequence"; id: string; bars: number }
  | { kind: "tempo"; bpm: number }
  | { kind: "loop"; bars: LoopSpec }
  | { kind: "key"; slot: InstrumentSlot | "all"; key: ResolvedKey | null }
  | { kind: "transpose"; slot: InstrumentSlot | "all"; semitones: number }
  | {
      kind: "inst";
      slot: InstrumentSlot;
      patch?: string;
      notes?: string | null;
      sequence?: string;
      pattern?: number | number[];
    }
  | {
      kind: "drums";
      beat?: string | null;
      sequence?: string;
      kit?: string;
      pattern?: number | number[];
    }
  | { kind: "fx"; bus: FxBus; id: string }
  | { kind: "set"; values: Record<string, number>; owners?: Record<string, KnobOwner> };

export function normalizePattern(pattern: PatternSpec, bars: number): number[] | null {
  if (pattern === null) return null;
  const raw = typeof pattern === "number" ? [pattern] : pattern;
  return raw.length ? Array.from({ length: bars }, (_, idx) => raw[idx % raw.length]) : null;
}

export function patternsEqual(a: PatternSpec, b: PatternSpec, bars: number): boolean {
  const [na, nb] = [normalizePattern(a, bars), normalizePattern(b, bars)];
  if (na === null || nb === null) return na === nb;
  return na.length === nb.length && na.every((val, idx) => val === nb[idx]);
}

export const loopsEqual = (a: LoopSpec, b: LoopSpec): boolean =>
  a === null || b === null ? a === b : a[0] === b[0] && a[1] === b[1];

function defaultPat(
  ref: string | null,
  seq: string,
  basePat: number[] | null,
  seqPat: number[] | null
) {
  if (ref === "$base" || (ref === null && seq === "$base")) return basePat;
  return ref === null ? seqPat : null;
}

const instDefPat = (s: InstrumentSlot, ref: string | null, seq: string, ctx: RigContext) =>
  defaultPat(ref, seq, ctx.base.inst[s]!.pattern, ctx.meta.sketch[seq]?.instPatterns[s] ?? null);

const drumDefPat = (ref: string | null, seq: string, ctx: RigContext) =>
  defaultPat(ref, seq, ctx.base.drums.pattern, ctx.meta.sketch[seq]?.drumPattern ?? null);

function setInstFields(
  st: NonNullable<RigStageState["inst"][InstrumentSlot]>,
  slot: InstrumentSlot,
  fields: { patch?: string; notes?: string | null; pattern?: number | number[] },
  seq: string,
  ctx: RigContext
): void {
  if (fields.patch !== undefined) st.patch = fields.patch;
  if (fields.notes !== undefined) {
    st.notes = fields.notes;
    st.pattern = clonePattern(instDefPat(slot, fields.notes, seq, ctx));
  }
  if (fields.pattern !== undefined) st.pattern = clonePattern(fields.pattern);
}

function setDrumsFields(
  d: RigStageState["drums"],
  fields: { beat?: string | null; kit?: string; pattern?: number | number[] },
  seq: string,
  ctx: RigContext
): void {
  if (fields.beat !== undefined) {
    d.beat = fields.beat;
    d.pattern = clonePattern(drumDefPat(fields.beat, seq, ctx));
  }
  if (fields.kit !== undefined) d.kit = fields.kit;
  if (fields.pattern !== undefined) d.pattern = clonePattern(fields.pattern);
}

function applySequenceDefaults(target: RigStageState, seqId: string, ctx: RigContext): void {
  const { base, meta } = ctx;
  target.sequence = seqId;
  const sm = seqId === "$base" ? null : meta.sketch[seqId];
  target.bars = sm ? sm.bars : base.bars;
  target.tempo = sm ? sm.tempo : base.tempo;
  target.loop = cloneLoop(sm ? sm.loop : base.loop);
  for (const s of slotsOf(base.instCount)) {
    setInstFields(target.inst[s]!, s, { notes: null }, seqId, ctx);
  }
  setDrumsFields(target.drums, { beat: null }, seqId, ctx);
}

const cloneKey = (k: ResolvedKey | null | undefined): ResolvedKey | null =>
  k ? { root: k.root, scale: k.scale } : null;

function applyPatchKey(target: RigStageState, key: RigPatch["key"], count: number): void {
  if (key === undefined) return;
  if (key === null) {
    for (const s of slotsOf(count)) target.key[s] = null;
    return;
  }
  if (Object.hasOwn(key, "root") || Object.hasOwn(key, "scale")) {
    const resolved = normalizeKeySpec(key as KeySpec);
    for (const s of slotsOf(count)) target.key[s] = cloneKey(resolved);
    return;
  }
  for (const [k, v] of Object.entries(key)) {
    if (v !== undefined) {
      target.key[Number(k) as InstrumentSlot] = v === null ? null : normalizeKeySpec(v);
    }
  }
}

function applyPatchTranspose(
  target: RigStageState,
  transpose: RigPatch["transpose"],
  count: number
) {
  if (typeof transpose === "number") {
    for (const s of slotsOf(count)) target.transpose[s] = transpose;
    return;
  }
  for (const [k, v] of Object.entries(transpose ?? {})) {
    if (v !== undefined) target.transpose[Number(k) as InstrumentSlot] = v;
  }
}

function applyPatchMedia(target: RigStageState, patch: RigPatch, ctx: RigContext): void {
  for (const [k, e] of Object.entries(patch.inst ?? {})) {
    const s = Number(k) as InstrumentSlot;
    if (e && target.inst[s]) setInstFields(target.inst[s]!, s, e, target.sequence, ctx);
  }
  if (patch.drums) setDrumsFields(target.drums, patch.drums, target.sequence, ctx);
  for (const [bus, id] of Object.entries(patch.fx ?? {})) {
    if (id !== undefined) target.fx[bus as FxBus] = id;
  }
}

function applyPatchToTarget(target: RigStageState, patch: RigPatch, ctx: RigContext): void {
  if (patch.sequence !== undefined) applySequenceDefaults(target, patch.sequence, ctx);
  if (patch.tempo !== undefined) target.tempo = patch.tempo;
  if (patch.loop !== undefined) target.loop = cloneLoop(patch.loop);
  applyPatchKey(target, patch.key, ctx.base.instCount);
  applyPatchTranspose(target, patch.transpose, ctx.base.instCount);
  applyPatchMedia(target, patch, ctx);
}

function overlayValidKnobs(
  knobs: Record<string, number>,
  source: Readonly<Record<string, number>> | undefined
): void {
  for (const [key, val] of Object.entries(source ?? {})) {
    if (Object.hasOwn(knobs, key)) knobs[key] = Math.max(0, Math.min(1, val));
  }
}

export function composeTargetState(
  ctx: RigContext,
  statePatch: RigPatch | null,
  cues: readonly RigPatch[],
  layers: readonly RigPatch[],
  manualKnobs?: Readonly<Record<string, number>>
): RigStageState {
  const target = createBaseStage(ctx);
  const stack = [...(statePatch ? [statePatch] : []), ...cues, ...layers];
  for (const patch of stack) applyPatchToTarget(target, patch, ctx);
  const defaults = buildDefaultKnobs(target, ctx);
  target.knobs = defaults.knobs;
  target.knobOwners = defaults.owners;
  for (const patch of stack) overlayValidKnobs(target.knobs, patch.set);
  overlayValidKnobs(target.knobs, manualKnobs);
  return target;
}

const mediaKey = (seq: string, override: string | null) =>
  override ?? (seq === "$base" ? "$base" : `seq:${seq}`);

function diffPattern(
  reloaded: boolean,
  defPat: number[] | null,
  livePat: PatternSpec,
  targetPat: PatternSpec,
  bars: number
): number | number[] | undefined {
  if (targetPat === null || patternsEqual(reloaded ? defPat : livePat, targetPat, bars)) {
    return undefined;
  }
  return clonePattern(targetPat) as number | number[];
}

function diffKey(live: RigStageState, target: RigStageState, count: number): DiffAction[] {
  const slots = slotsOf(count);
  const changed = slots.filter((s) => !keysEqual(live.key[s] ?? null, target.key[s] ?? null));
  if (!changed.length) return [];
  const first = target.key[changed[0]] ?? null;
  if (
    changed.length === slots.length &&
    changed.every((s) => keysEqual(target.key[s] ?? null, first))
  ) {
    return [{ kind: "key", slot: "all", key: cloneKey(first) }];
  }
  return changed.map((slot) => ({
    kind: "key",
    slot,
    key: cloneKey(target.key[slot] ?? null),
  }));
}

function diffTranspose(live: RigStageState, target: RigStageState, count: number): DiffAction[] {
  const slots = slotsOf(count);
  const changed = slots.filter((s) => (live.transpose[s] ?? 0) !== (target.transpose[s] ?? 0));
  if (!changed.length) return [];
  const first = target.transpose[changed[0]] ?? 0;
  if (
    changed.length === slots.length &&
    changed.every((s) => (target.transpose[s] ?? 0) === first)
  ) {
    return [{ kind: "transpose", slot: "all", semitones: first }];
  }
  return changed.map((slot) => ({
    kind: "transpose",
    slot,
    semitones: target.transpose[slot] ?? 0,
  }));
}

function diffSingleInst(
  slot: InstrumentSlot,
  live: RigStageState,
  target: RigStageState,
  seqChanged: boolean,
  ctx: RigContext
): DiffAction | null {
  const [ls, ts] = [live.inst[slot]!, target.inst[slot]!];
  const action: Extract<DiffAction, { kind: "inst" }> = { kind: "inst", slot };
  if (ls.patch !== ts.patch) action.patch = ts.patch;
  const fromKey = seqChanged ? mediaKey(target.sequence, null) : mediaKey(live.sequence, ls.notes);
  if (fromKey !== mediaKey(target.sequence, ts.notes)) {
    action.notes = ts.notes;
    action.sequence = target.sequence;
  }
  const pat = diffPattern(
    action.notes !== undefined || seqChanged,
    instDefPat(slot, ts.notes, target.sequence, ctx),
    ls.pattern,
    ts.pattern,
    target.bars
  );
  if (pat !== undefined) action.pattern = pat;
  return Object.keys(action).length > 2 ? action : null;
}

function diffDrums(
  live: RigStageState,
  target: RigStageState,
  seqChanged: boolean,
  ctx: RigContext
) {
  const action: Extract<DiffAction, { kind: "drums" }> = { kind: "drums" };
  const fromKey = seqChanged
    ? mediaKey(target.sequence, null)
    : mediaKey(live.sequence, live.drums.beat);
  if (fromKey !== mediaKey(target.sequence, target.drums.beat)) {
    action.beat = target.drums.beat;
    action.sequence = target.sequence;
  }
  if (live.drums.kit !== target.drums.kit) action.kit = target.drums.kit;
  const pat = diffPattern(
    action.beat !== undefined || seqChanged,
    drumDefPat(target.drums.beat, target.sequence, ctx),
    live.drums.pattern,
    target.drums.pattern,
    target.bars
  );
  if (pat !== undefined) action.pattern = pat;
  return Object.keys(action).length > 1 ? action : null;
}

function swapKnobs(
  knobs: Record<string, number>,
  oldMap: Record<string, number>,
  newMap: Record<string, number>
): void {
  for (const key of Object.keys(oldMap)) delete knobs[key];
  Object.assign(knobs, newMap);
}

function diffKnobs(live: RigStageState, target: RigStageState, ctx: RigContext): DiffAction | null {
  const post: Record<string, number> = { ...live.knobs };
  for (const s of slotsOf(ctx.base.instCount)) {
    const [a, b] = [live.inst[s]!.patch, target.inst[s]!.patch];
    if (a !== b) swapKnobs(post, slotKnobs(s, a, ctx), slotKnobs(s, b, ctx));
  }
  for (const bus of FX_BUSES) {
    if (live.fx[bus] !== target.fx[bus]) {
      swapKnobs(post, fxKnobs(bus, live.fx[bus], ctx), fxKnobs(bus, target.fx[bus], ctx));
    }
  }
  const values: Record<string, number> = {};
  const owners: Record<string, KnobOwner> = {};
  for (const [k, v] of Object.entries(target.knobs)) {
    if (!Object.hasOwn(post, k)) continue;
    if (Math.abs(v - post[k]) > KNOB_EPSILON) {
      values[k] = v;
      owners[k] = target.knobOwners[k];
    }
  }
  return Object.keys(values).length > 0 ? { kind: "set", values, owners } : null;
}

function baseTransport(
  seqChanged: boolean,
  live: RigStageState,
  target: RigStageState,
  ctx: RigContext
): { tempo: number; loop: LoopSpec } {
  if (!seqChanged) return { tempo: live.tempo, loop: live.loop };
  const sm = target.sequence === "$base" ? null : ctx.meta.sketch[target.sequence];
  return { tempo: sm ? sm.tempo : ctx.base.tempo, loop: sm ? sm.loop : ctx.base.loop };
}

export function computeRigDiff(live: RigStageState, target: RigStageState, ctx: RigContext) {
  const actions: DiffAction[] = [];
  const seqChanged = live.sequence !== target.sequence;
  const transport = baseTransport(seqChanged, live, target, ctx);
  if (seqChanged) actions.push({ kind: "sequence", id: target.sequence, bars: target.bars });
  if (Math.abs(transport.tempo - target.tempo) > KNOB_EPSILON) {
    actions.push({ kind: "tempo", bpm: target.tempo });
  }
  if (!loopsEqual(transport.loop, target.loop)) {
    actions.push({ kind: "loop", bars: cloneLoop(target.loop) });
  }
  actions.push(...diffKey(live, target, ctx.base.instCount));
  actions.push(...diffTranspose(live, target, ctx.base.instCount));
  for (const s of slotsOf(ctx.base.instCount)) {
    const a = diffSingleInst(s, live, target, seqChanged, ctx);
    if (a) actions.push(a);
  }
  const d = diffDrums(live, target, seqChanged, ctx);
  if (d) actions.push(d);
  for (const bus of FX_BUSES) {
    if (live.fx[bus] !== target.fx[bus]) actions.push({ kind: "fx", bus, id: target.fx[bus] });
  }
  const k = diffKnobs(live, target, ctx);
  if (k) actions.push(k);
  return actions;
}

function applySlotAction(
  live: RigStageState,
  a: Extract<DiffAction, { kind: "inst" | "drums" | "fx" }>,
  ctx: RigContext
): void {
  if (a.kind === "inst") {
    const ls = live.inst[a.slot]!;
    if (a.patch !== undefined) {
      swapKnobs(live.knobs, slotKnobs(a.slot, ls.patch, ctx), slotKnobs(a.slot, a.patch, ctx));
    }
    setInstFields(ls, a.slot, a, a.sequence ?? live.sequence, ctx);
  } else if (a.kind === "drums") {
    setDrumsFields(live.drums, a, a.sequence ?? live.sequence, ctx);
  } else {
    swapKnobs(live.knobs, fxKnobs(a.bus, live.fx[a.bus], ctx), fxKnobs(a.bus, a.id, ctx));
    live.fx[a.bus] = a.id;
  }
}

function applyMusicalAction(
  live: RigStageState,
  action: Extract<DiffAction, { kind: "key" | "transpose" }>,
  count: number
): void {
  const targets = action.slot === "all" ? slotsOf(count) : [action.slot];
  if (action.kind === "key") {
    for (const s of targets) live.key[s] = cloneKey(action.key);
  } else {
    for (const s of targets) live.transpose[s] = action.semitones;
  }
}

export function applyActionToLive(live: RigStageState, action: DiffAction, ctx: RigContext): void {
  if (action.kind === "sequence") applySequenceDefaults(live, action.id, ctx);
  else if (action.kind === "tempo") live.tempo = action.bpm;
  else if (action.kind === "loop") live.loop = cloneLoop(action.bars);
  else if (action.kind === "key" || action.kind === "transpose") {
    applyMusicalAction(live, action, ctx.base.instCount);
  } else if (action.kind === "set") Object.assign(live.knobs, action.values);
  else applySlotAction(live, action, ctx);
}
