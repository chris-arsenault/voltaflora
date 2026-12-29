import type { MusicalControl } from "../audio/protocol";
import type { Session } from "../engine/model";
import { collectControls, resolvePatternOrder } from "../engine/synthHelpers";
import type { Quantize } from "../engine/synthTypes";
import { instrumentAt, instrumentCount } from "../library/multiInstrument";
import { assertPatchSlots, buildBaseline, buildBenchMeta } from "../rig/baseline";
import * as diff from "../rig/diff";
import * as rigModel from "../rig/model";
import type { BenchKind, ProjectRig, RigPatch } from "../rig/model";
import * as sched from "../rig/scheduler";
import { expand } from "../sequencing/patterns";
import { toast } from "../editor/dom";
import { draw } from "../editor/draw";
import { checkpoint, update } from "../editor/history";
import { onPlayStateChange, onWorkletTick, publisher } from "../editor/playback";
import { studioState } from "../editor/state";
import { transport } from "../editor/transport";
import { playbackSequence } from "./patternStrip";
import * as swap from "./performSwap";

export type PerformSessionView = {
  activeState: string | null;
  appliedCues: string[];
  activeLayers: string[];
  defaultFade: number;
  defaultQuantize: Quantize;
};
export type KnobOption = { address: string; value: number };

let sessionRef: Session | null = null;
let baseline: diff.RigBaseline | null = null;
let liveStage: diff.RigStageState | null = null;
let activeCtx: diff.RigContext | null = null;
let activeState: string | null = null;
let appliedCues: Array<{ name: string; patch: RigPatch }> = [];
let activeLayers: string[] = [];
let hasIdleSwap = false;
let pendingMusicalSync = false;
let defaultFade = 0.25;
let defaultQuantize: Quantize = "immediate";
let lastTickBar: number | null = null;
let lastTickPhase: number | null = null;
let hooksInstalled = false;
const resetListeners = new Set<() => void>();

const scheduler = sched.createTransitionScheduler((actions, opts) => {
  if (activeCtx) executeBatch(actions, opts, activeCtx);
});

const docOrBase = (id: string, baseDoc: string, bucket: Record<string, string>) =>
  id === "$base" ? baseDoc : bucket[id];

function isEditingPerformInput(): boolean {
  const el = document.activeElement;
  return Boolean(el?.closest(".performView") && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));
}

function cancelScheduled(): void {
  scheduler.cancel();
  lastTickBar = null;
  lastTickPhase = null;
}

function handleWorkletTick(work: AudioWorkletNode, phase: number, bar: number): void {
  if (!scheduler.hasPending()) return;
  if (work !== studioState.work || sessionRef !== studioState.g) return cancelScheduled();
  if (lastTickBar === null || lastTickPhase === null) {
    lastTickBar = bar;
    lastTickPhase = phase;
    return;
  }
  const crossedBar = bar !== lastTickBar || phase < lastTickPhase - 0.5;
  lastTickBar = bar;
  lastTickPhase = phase;
  if (!crossedBar) return;
  scheduler.onBar();
  if (!scheduler.hasPending()) cancelScheduled();
  if (isEditingPerformInput()) transport();
  else draw();
}

function handlePlayState(running: boolean, reset: boolean): void {
  if (running) {
    if (sessionRef === studioState.g) {
      swap.replayPendingMusical(liveStage, baseline, pendingMusicalSync);
      pendingMusicalSync = false;
    }
    return;
  }
  cancelScheduled();
  if (reset) pendingMusicalSync = false;
}

export function onPerformReset(fn: () => void): () => void {
  resetListeners.add(fn);
  return () => resetListeners.delete(fn);
}

function resetBaseline(): void {
  pendingMusicalSync = false;
  baseline = buildBaseline(studioState.g);
  const meta = buildBenchMeta(getRig().bench, baseline.instCount);
  liveStage = diff.createBaseStage({ base: baseline, meta });
}

export function ensurePerformSession(): void {
  if (!hooksInstalled) {
    hooksInstalled = true;
    onWorkletTick(handleWorkletTick);
    onPlayStateChange(handlePlayState);
  }
  const count = instrumentCount(studioState.g);
  const changed =
    sessionRef !== studioState.g || !baseline || !liveStage || baseline.instCount !== count;
  if (changed) {
    cancelScheduled();
    activeState = null;
    appliedCues = [];
    activeLayers = [];
    hasIdleSwap = false;
    sessionRef = studioState.g;
    resetBaseline();
    for (const fn of resetListeners) fn();
  }
  const rig = getRig();
  if (activeState && activeState !== "$base" && !Object.hasOwn(rig.states, activeState)) {
    activeState = null;
  }
  activeLayers = activeLayers.filter((n) => Object.hasOwn(rig.layers, n));
  appliedCues = appliedCues.filter((e) => Object.hasOwn(rig.cues, e.name));
}

export const getRig = (): ProjectRig => studioState.g.rig ?? rigModel.emptyRig();

export function getPerformSession(): PerformSessionView {
  ensurePerformSession();
  return {
    activeState,
    appliedCues: appliedCues.map((c) => c.name),
    activeLayers: [...activeLayers],
    defaultFade,
    defaultQuantize,
  };
}

export function getPerformSnapshot() {
  ensurePerformSession();
  const baseKnobs: Record<string, number> = {};
  if (baseline) for (const map of Object.values(baseline.knobs)) Object.assign(baseKnobs, map);
  return { live: liveStage!, baseKnobs };
}

export function setPerformDefaults(fade: number, quantize: Quantize): void {
  if (Number.isFinite(fade) && fade >= 0) defaultFade = fade;
  defaultQuantize = quantize;
}

export function listControllableKnobs(): KnobOption[] {
  const out: KnobOption[] = [];
  for (const [address, { node, key }] of collectControls(studioState.g)) {
    const val = node.p[key];
    if (typeof val === "number" && Number.isFinite(val))
      out.push({ address, value: Math.round(val * 1000) / 1000 });
  }
  return out.sort((a, b) => a.address.localeCompare(b.address));
}

export function mutateRig(fn: (rig: ProjectRig) => void): boolean {
  ensurePerformSession();
  return update(() => {
    const next = studioState.g.rig ? rigModel.cloneRig(studioState.g.rig) : rigModel.emptyRig();
    fn(next);
    rigModel.validateProjectRig(next);
    if (rigModel.hasRigContent(next)) studioState.g.rig = next;
    else delete studioState.g.rig;
    sessionRef = studioState.g;
  });
}

export function renamePerformTracking(
  sec: "states" | "cues" | "layers",
  prev: string,
  next: string
): void {
  if (sec === "states" && activeState === prev) activeState = next;
  if (sec === "layers") activeLayers = activeLayers.map((l) => (l === prev ? next : l));
  if (sec === "cues") {
    appliedCues = appliedCues.map((c) => (c.name === prev ? { ...c, name: next } : c));
  }
}

export function clearDeletedBenchFromLive(kind: BenchKind, id: string): void {
  if (liveStage && baseline) swap.clearBenchRefInStage(liveStage, baseline.instCount, kind, id);
}

function recordSwapInLive(kind: BenchKind, id: string, targetKey: string): void {
  if (!liveStage || !baseline) return;
  const ctx = { base: baseline, meta: buildBenchMeta(getRig().bench, baseline.instCount) };
  const action = swap.buildSwapDiffAction(kind, id, targetKey, liveStage, ctx);
  diff.applyActionToLive(liveStage, action, ctx);
}

export function hotSwapBenchItem(
  kind: BenchKind,
  id: string,
  targetKey: string,
  fade = defaultFade,
  quantize = defaultQuantize
): boolean {
  ensurePerformSession();
  const bucket = getRig().bench[kind];
  if (!Object.hasOwn(bucket, id)) return (toast(`Bench ${kind} "${id}" not found.`), false);
  const docText = bucket[id];
  const live = Boolean(studioState.run && studioState.work);
  const run = () => {
    sessionRef = swap.applySingleBenchSwap(kind, docText, targetKey, { fade, quantize, live });
    recordSwapInLive(kind, id, targetKey);
    if (!activeState && !appliedCues.length && !activeLayers.length) hasIdleSwap = true;
  };
  try {
    if (live) {
      checkpoint();
      run();
      draw();
    } else update(run);
    toast(`Swapped "${id}" into ${targetKey}`);
    return true;
  } catch (err: unknown) {
    toast(err instanceof Error ? err.message : String(err));
    return false;
  }
}

function execInst(
  a: Extract<diff.DiffAction, { kind: "inst" }>,
  opts: swap.SwapOpts,
  m: MusicalControl[],
  baked?: Readonly<Record<string, number>>
): void {
  const idx = a.slot - 1;
  const rig = getRig();
  const patchDoc = a.patch
    ? docOrBase(a.patch, baseline!.inst[a.slot]!.patch, rig.bench.patch)
    : undefined;
  const notesDoc =
    a.notes !== undefined
      ? swap.resolveSeqSubDoc("notes", a.notes, a.sequence ?? "$base", rig, baseline!, a.slot)
      : undefined;
  if (patchDoc || notesDoc) {
    sessionRef = swap.applyCombinedInstSwap(idx, patchDoc, notesDoc, opts, baked);
  }
  const tr = instrumentAt(studioState.g, idx);
  if (a.pattern === undefined || !tr.patterns) return;
  const order = resolvePatternOrder(a.pattern, studioState.g.bars, tr.patterns.bank);
  tr.patterns.order = order;
  expand(tr);
  m.push({
    kind: "instPattern",
    instrument: idx,
    order,
    quantize: sched.toPatternQuantize(opts.quantize),
  });
}

function execDrums(
  a: Extract<diff.DiffAction, { kind: "drums" }>,
  opts: swap.SwapOpts,
  m: MusicalControl[]
): void {
  const rig = getRig();
  const beatDoc =
    a.beat !== undefined
      ? swap.resolveSeqSubDoc("drums", a.beat, a.sequence ?? "$base", rig, baseline!)
      : undefined;
  const kitDoc = swap.resolveKitDoc(a.kit, rig, baseline!);
  if (beatDoc || kitDoc) sessionRef = swap.applyCombinedDrumsSwap(beatDoc, kitDoc, opts);
  if (a.pattern === undefined || !studioState.g.drumPatterns) return;
  const order = resolvePatternOrder(a.pattern, studioState.g.bars, studioState.g.drumPatterns.bank);
  studioState.g.drumPatterns.order = order;
  m.push({ kind: "drumPattern", order, quantize: sched.toPatternQuantize(opts.quantize) });
}

function execKeyAction(a: Extract<diff.DiffAction, { kind: "key" }>, q: Quantize): MusicalControl {
  const inst = a.slot !== "all" ? { instrument: a.slot - 1 } : {};
  return {
    kind: "key",
    key: a.key ? { ...a.key } : null,
    ...inst,
    quantize: sched.toMusicalQuantize(q),
  };
}

function execAction(
  a: diff.DiffAction,
  opts: swap.SwapOpts,
  out: swap.BatchOut,
  plan: swap.BatchKnobPlan
): void {
  if (a.kind === "tempo" || a.kind === "loop" || a.kind === "transpose") {
    return swap.execTimingAction(a, opts.quantize, out.musical);
  }
  if (a.kind === "key") return void out.musical.push(execKeyAction(a, opts.quantize));
  if (a.kind === "set") return swap.execKnobsAction(plan.remaining, opts.fade, out);
  if (a.kind === "sequence") {
    const doc = docOrBase(a.id, baseline!.sequence, getRig().bench.sketch);
    sessionRef = swap.applySequenceSwap(doc, opts);
    return;
  }
  if (a.kind === "fx") {
    const doc = docOrBase(a.id, baseline!.fx[a.bus], getRig().bench.fx);
    sessionRef = swap.applyFxSwap(a.bus, doc, opts, plan.baked[diff.fxOwner(a.bus)]);
    return;
  }
  if (a.kind === "inst") execInst(a, opts, out.musical, plan.baked[diff.instOwner(a.slot)]);
  else execDrums(a, opts, out.musical);
}

function executeBatch(
  actions: readonly diff.DiffAction[],
  opts: { fade: number; quantize: Quantize },
  ctx: diff.RigContext
): void {
  const live = Boolean(studioState.run && studioState.work);
  const out: swap.BatchOut = { musical: [], ramps: [], controls: [] };
  const plan = swap.partitionBatchKnobs(actions);
  for (const action of actions) {
    execAction(action, { ...opts, live }, out, plan);
    diff.applyActionToLive(liveStage!, action, ctx);
  }
  if (!live || !studioState.work) {
    if (actions.some((a) => a.kind === "key" || a.kind === "transpose")) pendingMusicalSync = true;
    return;
  }
  if (out.musical.length) {
    swap.normalizeSessionForWorklet(studioState.g);
    publisher.compileDelta(studioState.work, playbackSequence(studioState.g));
    studioState.work.port.postMessage({ musical: out.musical });
  }
  if (out.ramps.length) publisher.ramps(studioState.work, out.ramps);
  if (out.controls.length) publisher.controls(studioState.work, out.controls);
}

function dispatchTransition(actions: diff.DiffAction[], resolved: sched.ResolvedTransition): void {
  if (actions.length) checkpoint();
  if (studioState.run && studioState.work) {
    scheduler.schedule(actions, resolved);
    if (scheduler.hasPending()) {
      lastTickBar = studioState.elapsed;
      lastTickPhase = studioState.phase;
    }
    return;
  }
  for (const b of sched.planBatches(actions, resolved)) executeBatch(b.actions, b, activeCtx!);
}

function runPerformTransition(source: RigPatch | null, commit: () => void): boolean {
  ensurePerformSession();
  if (!activeState && !appliedCues.length && !activeLayers.length && !hasIdleSwap) resetBaseline();
  cancelScheduled();
  const rig = getRig();
  const [prevState, prevCues, prevLayers] = [activeState, [...appliedCues], [...activeLayers]];
  try {
    if (source) assertPatchSlots(source, baseline!.instCount);
    const resolved = sched.resolveTransition(source, undefined, rig.transitions);
    commit();
    activeCtx = { base: baseline!, meta: buildBenchMeta(rig.bench, baseline!.instCount) };
    const statePatch = activeState && activeState !== "$base" ? rig.states[activeState] : null;
    const target = diff.composeTargetState(
      activeCtx,
      statePatch,
      appliedCues.map((c) => c.patch),
      activeLayers.map((n) => rig.layers[n])
    );
    dispatchTransition(diff.computeRigDiff(liveStage!, target, activeCtx), resolved);
    draw();
    return true;
  } catch (err: unknown) {
    activeState = prevState;
    appliedCues = prevCues;
    activeLayers = prevLayers;
    toast(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function triggerState(name: string): boolean {
  ensurePerformSession();
  const rig = getRig();
  if (name !== "$base" && !Object.hasOwn(rig.states, name))
    return (toast(`Unknown state "${name}"`), false);
  return runPerformTransition(name === "$base" ? null : rig.states[name], () => {
    activeState = name;
    appliedCues = [];
    activeLayers = [];
  });
}

export function triggerCue(name: string): boolean {
  ensurePerformSession();
  if (!Object.hasOwn(getRig().cues, name)) return (toast(`Unknown cue "${name}"`), false);
  const patch = getRig().cues[name];
  return runPerformTransition(patch, () => appliedCues.push({ name, patch }));
}

export function toggleLayer(name: string): boolean {
  ensurePerformSession();
  if (!Object.hasOwn(getRig().layers, name)) return (toast(`Unknown layer "${name}"`), false);
  const patch = getRig().layers[name];
  return runPerformTransition(patch, () => {
    activeLayers = activeLayers.includes(name)
      ? activeLayers.filter((n) => n !== name)
      : [...activeLayers, name];
  });
}
