import { cloneData } from "../engine/clone";
import type { FxBus, InstrumentSlot, Quantize } from "../engine/synthTypes";
import { normalizeKeySpec, type KeySpec } from "../sequencing/keyMap";

export const BENCH_KINDS = ["patch", "fx", "notes", "drums", "sketch", "kit"] as const;
export type BenchKind = (typeof BENCH_KINDS)[number];

export const TRANSITION_TARGETS = [
  "tempo",
  "key",
  "transpose",
  "loop",
  "sequence",
  "drums",
  "fx",
  "fxA",
  "fxB",
  "fxC",
  "inst",
  "inst1",
  "inst2",
  "inst3",
  "inst4",
  "set",
] as const;
export type TransitionTarget = (typeof TRANSITION_TARGETS)[number];

export interface TransitionStep {
  atBar: number;
  apply: TransitionTarget[];
  fade?: number;
  quantize?: Quantize;
}

export interface TransitionProfile {
  quantize?: Quantize;
  fade?: number;
  steps?: TransitionStep[];
}

export interface RigInstTarget {
  patch?: string;
  notes?: string;
  pattern?: number | number[];
}

export interface RigDrumsTarget {
  beat?: string;
  kit?: string;
  pattern?: number | number[];
}

export interface RigPatch {
  transition?: string;
  fade?: number;
  quantize?: Quantize;
  tempo?: number;
  key?: KeySpec | null | Partial<Record<InstrumentSlot, KeySpec | null>>;
  transpose?: number | Partial<Record<InstrumentSlot, number>>;
  loop?: [number, number] | null;
  sequence?: string;
  inst?: Partial<Record<InstrumentSlot, RigInstTarget>>;
  drums?: RigDrumsTarget;
  fx?: Partial<Record<FxBus, string>>;
  set?: Record<string, number>;
}

export interface ProjectBench {
  patch: Record<string, string>;
  fx: Record<string, string>;
  notes: Record<string, string>;
  drums: Record<string, string>;
  sketch: Record<string, string>;
  kit: Record<string, string>;
}

export interface ProjectRig {
  bench: ProjectBench;
  transitions: Record<string, TransitionProfile>;
  states: Record<string, RigPatch>;
  cues: Record<string, RigPatch>;
  layers: Record<string, RigPatch>;
}

const QUANTIZE_SET = new Set<string>(["immediate", "beat", "bar", "loop"]);
const TRANSITION_TARGET_SET = new Set<string>(TRANSITION_TARGETS);
const BENCH_KIND_SET = new Set<string>(BENCH_KINDS);
const SLOT_KEYS = new Set<string>(["1", "2", "3", "4"]);
const BUS_KEYS = new Set<string>(["A", "B", "C"]);
const RIG_KEYS = new Set<string>(["bench", "transitions", "states", "cues", "layers"]);
const STEP_KEYS = new Set<string>(["atBar", "apply", "fade", "quantize"]);
const PROFILE_KEYS = new Set<string>(["quantize", "fade", "steps"]);
const INST_KEYS = new Set<string>(["patch", "notes", "pattern"]);
const DRUMS_KEYS = new Set<string>(["beat", "kit", "pattern"]);
const KEY_SPEC_KEYS = new Set<string>(["root", "scale"]);
const PATCH_KEYS = new Set<string>(
  "transition fade quantize tempo key transpose loop sequence inst drums fx set".split(" ")
);
const DOC_HEADER_PREFIX_RE = /^Voltaflora (\w+) 1 /i;
const RIG_HEADER_LINE_RE = /^(?:Bench|Transition|State|Cue|Layer)(?:\s|$)/i;
const FORBIDDEN_NAMES = new Set<string>(["__proto__", "prototype", "constructor"]);

export function emptyBench(): ProjectBench {
  return { patch: {}, fx: {}, notes: {}, drums: {}, sketch: {}, kit: {} };
}

export function emptyRig(): ProjectRig {
  return { bench: emptyBench(), transitions: {}, states: {}, cues: {}, layers: {} };
}

export function hasRigContent(rig?: ProjectRig | null): boolean {
  if (!rig) return false;
  if (BENCH_KINDS.some((kind) => Object.keys(rig.bench?.[kind] ?? {}).length > 0)) return true;
  return (["transitions", "states", "cues", "layers"] as const).some(
    (sec) => Object.keys(rig[sec] ?? {}).length > 0
  );
}

export const cloneRig = (rig: ProjectRig): ProjectRig => cloneData(rig);

function assertRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw Error(`Expected an object for ${label}`);
  }
  return value as Record<string, unknown>;
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>, ctx: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw Error(`Unknown field "${key}" in ${ctx}`);
  }
}

export function assertRigName(name: string, label: string): void {
  if (
    typeof name !== "string" ||
    name.length < 1 ||
    name.length > 64 ||
    name.trim() !== name ||
    FORBIDDEN_NAMES.has(name)
  ) {
    throw Error(`Invalid ${label} name "${String(name)}" (use 1–64 trimmed characters)`);
  }
}

function assertFiniteRange(value: unknown, min: number, max: number, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw Error(`Invalid ${label}: expected number between ${min} and ${max}`);
  }
}

function assertQuantize(value: unknown, ctx: string): void {
  if (typeof value !== "string" || !QUANTIZE_SET.has(value)) {
    throw Error(`Invalid quantize "${String(value)}" in ${ctx}`);
  }
}

function assertFade(value: unknown, ctx: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw Error(`Invalid fade "${String(value)}" in ${ctx}`);
  }
}

function assertBenchHeader(kind: BenchKind, id: string, firstLine: string): void {
  const match = DOC_HEADER_PREFIX_RE.exec(firstLine);
  if (!match) {
    throw Error(`Bench ${kind} "${id}" must start with Voltaflora ${kind} 1 header`);
  }
  if (match[1].toLowerCase() !== kind) {
    throw Error(`Bench ${kind} "${id}" has wrong document kind "${match[1]}"`);
  }
  const rawTitle = firstLine.slice(match[0].length).trim();
  let title: unknown;
  try {
    title = JSON.parse(rawTitle);
  } catch {
    throw Error(`Bench ${kind} "${id}" has invalid header title`);
  }
  if (typeof title !== "string" || !title.trim() || title.length > 96) {
    throw Error(`Bench ${kind} "${id}" header title must be a 1–96 character string`);
  }
}

function assertBenchDoc(kind: BenchKind, id: string, doc: unknown): void {
  assertRigName(id, `bench ${kind}`);
  if (id === "$base") throw Error('Bench id "$base" is reserved');
  if (typeof doc !== "string" || !doc.trim()) {
    throw Error(`Bench ${kind} "${id}" must be a non-empty Voltaflora document`);
  }
  const lines = doc.trimStart().split(/\r?\n/);
  assertBenchHeader(kind, id, lines[0].trim());
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (RIG_HEADER_LINE_RE.test(trimmed)) {
      throw Error(
        `Bench ${kind} "${id}" contains disallowed rig header line "${trimmed.slice(0, 40)}"`
      );
    }
  }
}

function validateBench(raw: unknown): ProjectBench {
  const bench = assertRecord(raw, "rig.bench");
  assertAllowedKeys(bench, BENCH_KIND_SET, "rig.bench");
  for (const kind of BENCH_KINDS) {
    const bucket = assertRecord(bench[kind], `rig.bench.${kind}`);
    for (const [id, doc] of Object.entries(bucket)) {
      assertBenchDoc(kind, id, doc);
    }
  }
  return bench as unknown as ProjectBench;
}

function assertApplyTargets(apply: unknown, ctx: string): void {
  if (!Array.isArray(apply) || apply.length === 0) {
    throw Error(`Invalid apply in ${ctx}: expected non-empty array of targets`);
  }
  for (const target of apply) {
    if (typeof target !== "string" || !TRANSITION_TARGET_SET.has(target)) {
      throw Error(`Invalid transition target "${String(target)}" in ${ctx}`);
    }
  }
}

function validateTransitionStep(raw: unknown, ctx: string): void {
  const step = assertRecord(raw, ctx);
  assertAllowedKeys(step, STEP_KEYS, ctx);
  if (typeof step.atBar !== "number" || !Number.isInteger(step.atBar) || step.atBar < 0) {
    throw Error(`Invalid atBar in ${ctx}: expected non-negative integer`);
  }
  assertApplyTargets(step.apply, ctx);
  if (step.fade !== undefined) assertFade(step.fade, ctx);
  if (step.quantize !== undefined) assertQuantize(step.quantize, ctx);
}

function validateTransitionProfile(raw: unknown, name: string): void {
  assertRigName(name, "transition");
  const ctx = `transition "${name}"`;
  const profile = assertRecord(raw, ctx);
  assertAllowedKeys(profile, PROFILE_KEYS, ctx);
  if (profile.quantize !== undefined) assertQuantize(profile.quantize, ctx);
  if (profile.fade !== undefined) assertFade(profile.fade, ctx);
  if (profile.steps !== undefined) {
    if (!Array.isArray(profile.steps) || profile.steps.length === 0) {
      throw Error(`Invalid steps in ${ctx}: expected non-empty array`);
    }
    profile.steps.forEach((step, idx) => validateTransitionStep(step, `${ctx} step ${idx + 1}`));
  }
}

function assertBenchRef(ref: unknown, kind: BenchKind, bench: ProjectBench, ctx: string): void {
  if (typeof ref !== "string") throw Error(`Expected bench ${kind} id string in ${ctx}`);
  if (ref === "$base") return;
  if (!Object.hasOwn(bench[kind], ref)) {
    throw Error(`Unknown bench ${kind} "${ref}" referenced in ${ctx}`);
  }
}

function isPatternIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 16;
}

function assertPattern(value: unknown, ctx: string): void {
  if (isPatternIndex(value)) return;
  if (Array.isArray(value) && value.length > 0 && value.every(isPatternIndex)) return;
  throw Error(`Invalid pattern in ${ctx}: expected integer 0..16 or non-empty array of 0..16`);
}

function assertNoForbiddenOwnKeys(obj: Record<string, unknown>, ctx: string): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_NAMES.has(key)) throw Error(`Forbidden key "${key}" in ${ctx}`);
  }
}

function validateSingleKeySpec(value: unknown, ctx: string): void {
  const obj = assertRecord(value, ctx);
  assertNoForbiddenOwnKeys(obj, ctx);
  assertAllowedKeys(obj, KEY_SPEC_KEYS, ctx);
  normalizeKeySpec(obj as unknown as KeySpec);
}

function validateKeyField(value: unknown, ctx: string): void {
  if (value === null) return;
  const obj = assertRecord(value, `key in ${ctx}`);
  assertNoForbiddenOwnKeys(obj, `${ctx} key`);
  if (Object.hasOwn(obj, "root") || Object.hasOwn(obj, "scale")) {
    validateSingleKeySpec(obj, `key in ${ctx}`);
    return;
  }
  const entries = Object.entries(obj);
  if (!entries.length) throw Error(`Invalid key in ${ctx}: expected { root, scale } or slot map`);
  for (const [slot, entry] of entries) {
    if (!SLOT_KEYS.has(slot)) throw Error(`Invalid instrument slot "${slot}" in ${ctx} key`);
    if (entry !== null) validateSingleKeySpec(entry, `key[${slot}] in ${ctx}`);
  }
}

function validateTranspose(value: unknown, ctx: string): void {
  if (typeof value === "number") {
    assertFiniteRange(value, -48, 48, `transpose in ${ctx}`);
    return;
  }
  const map = assertRecord(value, `transpose in ${ctx}`);
  for (const [slot, semitones] of Object.entries(map)) {
    if (!SLOT_KEYS.has(slot)) throw Error(`Invalid instrument slot "${slot}" in ${ctx} transpose`);
    assertFiniteRange(semitones, -48, 48, `transpose[${slot}] in ${ctx}`);
  }
}

function validateLoop(value: unknown, ctx: string): void {
  if (value === null) return;
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !Number.isInteger(value[0]) ||
    !Number.isInteger(value[1]) ||
    value[0] < 1 ||
    value[0] > value[1] ||
    value[1] > 16
  ) {
    throw Error(`Invalid loop in ${ctx}: expected null or [a, b] integers with 1 <= a <= b <= 16`);
  }
}

function validateInstMap(raw: unknown, bench: ProjectBench, ctx: string): void {
  const inst = assertRecord(raw, `inst in ${ctx}`);
  for (const [slot, entry] of Object.entries(inst)) {
    if (!SLOT_KEYS.has(slot)) throw Error(`Invalid instrument slot "${slot}" in ${ctx}`);
    const slotCtx = `${ctx} inst[${slot}]`;
    const target = assertRecord(entry, slotCtx);
    assertAllowedKeys(target, INST_KEYS, slotCtx);
    if (target.patch !== undefined) assertBenchRef(target.patch, "patch", bench, slotCtx);
    if (target.notes !== undefined) assertBenchRef(target.notes, "notes", bench, slotCtx);
    if (target.pattern !== undefined) assertPattern(target.pattern, slotCtx);
  }
}

function validateDrumsTarget(raw: unknown, bench: ProjectBench, ctx: string): void {
  const drumsCtx = `${ctx} drums`;
  const drums = assertRecord(raw, drumsCtx);
  assertAllowedKeys(drums, DRUMS_KEYS, drumsCtx);
  if (drums.beat !== undefined) assertBenchRef(drums.beat, "drums", bench, drumsCtx);
  if (drums.kit !== undefined) assertBenchRef(drums.kit, "kit", bench, drumsCtx);
  if (drums.pattern !== undefined) assertPattern(drums.pattern, drumsCtx);
}

function validateFxMap(raw: unknown, bench: ProjectBench, ctx: string): void {
  const fx = assertRecord(raw, `fx in ${ctx}`);
  for (const [bus, ref] of Object.entries(fx)) {
    if (!BUS_KEYS.has(bus)) throw Error(`Invalid fx bus "${bus}" in ${ctx}`);
    assertBenchRef(ref, "fx", bench, `${ctx} fx.${bus}`);
  }
}

function validateKnobSet(raw: unknown, ctx: string): void {
  const set = assertRecord(raw, `set in ${ctx}`);
  for (const [knob, val] of Object.entries(set)) {
    if (!knob.trim()) throw Error(`Invalid empty knob name in ${ctx}`);
    assertFiniteRange(val, 0, 1, `knob "${knob}" in ${ctx}`);
  }
}

function validateRigPatchTiming(
  patch: Record<string, unknown>,
  transitions: Record<string, unknown>,
  ctx: string
): void {
  if (patch.transition !== undefined) {
    if (typeof patch.transition !== "string" || !Object.hasOwn(transitions, patch.transition)) {
      throw Error(`Unknown transition "${String(patch.transition)}" in ${ctx}`);
    }
  }
  if (patch.fade !== undefined) assertFade(patch.fade, ctx);
  if (patch.quantize !== undefined) assertQuantize(patch.quantize, ctx);
  if (patch.tempo !== undefined) assertFiniteRange(patch.tempo, 35, 250, `tempo in ${ctx}`);
  if (patch.key !== undefined) validateKeyField(patch.key, ctx);
  if (patch.transpose !== undefined) validateTranspose(patch.transpose, ctx);
  if (patch.loop !== undefined) validateLoop(patch.loop, ctx);
}

function validateRigPatch(
  raw: unknown,
  bench: ProjectBench,
  transitions: Record<string, unknown>,
  ctx: string
): void {
  const patch = assertRecord(raw, ctx);
  assertAllowedKeys(patch, PATCH_KEYS, ctx);
  validateRigPatchTiming(patch, transitions, ctx);
  if (patch.sequence !== undefined) assertBenchRef(patch.sequence, "sketch", bench, ctx);
  if (patch.inst !== undefined) validateInstMap(patch.inst, bench, ctx);
  if (patch.drums !== undefined) validateDrumsTarget(patch.drums, bench, ctx);
  if (patch.fx !== undefined) validateFxMap(patch.fx, bench, ctx);
  if (patch.set !== undefined) validateKnobSet(patch.set, ctx);
}

function validatePatchMap(
  raw: unknown,
  label: string,
  bench: ProjectBench,
  transitions: Record<string, unknown>
): void {
  const map = assertRecord(raw, `rig.${label}s`);
  for (const [name, patch] of Object.entries(map)) {
    assertRigName(name, label);
    if (label === "state" && name === "$base") {
      throw Error('State name "$base" is reserved');
    }
    validateRigPatch(patch, bench, transitions, `${label} "${name}"`);
  }
}

export function validateProjectRig(rig: ProjectRig): void {
  const root = assertRecord(rig, "rig");
  assertAllowedKeys(root, RIG_KEYS, "rig");
  const bench = validateBench(root.bench);
  const transitions = assertRecord(root.transitions, "rig.transitions");
  for (const [name, profile] of Object.entries(transitions)) {
    validateTransitionProfile(profile, name);
  }
  validatePatchMap(root.states, "state", bench, transitions);
  validatePatchMap(root.cues, "cue", bench, transitions);
  validatePatchMap(root.layers, "layer", bench, transitions);
}

export function serializeRigField(target: Record<string, unknown>, rig?: ProjectRig | null): void {
  if (rig && hasRigContent(rig)) target.rig = cloneRig(rig);
}

export function validateDocumentRig(doc: { kind?: unknown; rig?: unknown }): void {
  if (doc.kind === "project" && doc.rig !== undefined) {
    validateProjectRig(doc.rig as ProjectRig);
  }
}

export function attachValidatedRig(target: { rig?: ProjectRig }, rig: unknown): void {
  if (rig === undefined) return;
  validateProjectRig(rig as ProjectRig);
  if (hasRigContent(rig as ProjectRig)) target.rig = cloneRig(rig as ProjectRig);
}
