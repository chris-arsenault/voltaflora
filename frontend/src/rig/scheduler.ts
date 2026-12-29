import type {
  LoopQuantize,
  MusicalQuantize,
  PatternQuantize,
  Quantize,
} from "../engine/synthTypes";
import { fxOwner, instOwner, type DiffAction, type KnobOwner } from "./diff";
import {
  TRANSITION_TARGETS,
  type RigPatch,
  type TransitionProfile,
  type TransitionStep,
  type TransitionTarget,
} from "./model";

const QUANTIZE_SET = new Set<string>(["immediate", "beat", "bar", "loop"]);
const TARGET_SET = new Set<string>(TRANSITION_TARGETS);
const BUS_ORDER: Record<string, number> = { A: 0, B: 1, C: 2 };

export interface RigTransitionOptions {
  transition?: string;
  fade?: number;
  quantize?: Quantize;
  steps?: TransitionStep[];
}

export interface ResolvedTransition {
  fade: number;
  quantize: Quantize;
  steps: TransitionStep[] | null;
}

export interface ScheduledBatch {
  atBar: number;
  actions: DiffAction[];
  fade: number;
  quantize: Quantize;
}

export type StepExecutor = (
  actions: readonly DiffAction[],
  opts: { fade: number; quantize: Quantize }
) => void;

export interface TransitionScheduler {
  schedule(actions: readonly DiffAction[], resolved: ResolvedTransition): void;
  onBar(): void;
  cancel(): void;
  hasPending(): boolean;
}

export function toMusicalQuantize(q: Quantize): MusicalQuantize {
  return q === "loop" ? "bar" : q;
}

export function toLoopQuantize(q: Quantize): LoopQuantize {
  return q === "beat" ? "bar" : q;
}

export function toPatternQuantize(q: Quantize): PatternQuantize {
  return q === "immediate" ? "immediate" : "bar";
}

function assertFade(fade: number, ctx: string): number {
  if (!Number.isFinite(fade) || fade < 0) {
    throw Error(`Invalid fade "${String(fade)}" in ${ctx}`);
  }
  return fade;
}

function assertQuantize(q: Quantize, ctx: string): Quantize {
  if (!QUANTIZE_SET.has(q)) {
    throw Error(`Invalid quantize "${String(q)}" in ${ctx}`);
  }
  return q;
}

function assertStepTargets(apply: readonly TransitionTarget[], ctx: string): TransitionTarget[] {
  if (!Array.isArray(apply) || apply.length === 0) {
    throw Error(`Invalid apply in ${ctx}: expected non-empty array of targets`);
  }
  for (const target of apply) {
    if (!TARGET_SET.has(target)) {
      throw Error(`Invalid transition target "${String(target)}" in ${ctx}`);
    }
  }
  return [...apply];
}

function validateStep(step: TransitionStep, idx: number): TransitionStep {
  const ctx = `transition step ${idx + 1}`;
  if (!Number.isInteger(step.atBar) || step.atBar < 0) {
    throw Error(`Invalid atBar in ${ctx}: expected non-negative integer`);
  }
  const apply = assertStepTargets(step.apply, ctx);
  const out: TransitionStep = { atBar: step.atBar, apply };
  if (step.fade !== undefined) out.fade = assertFade(step.fade, ctx);
  if (step.quantize !== undefined) out.quantize = assertQuantize(step.quantize, ctx);
  return out;
}

function lookupProfile(
  profileName: string | undefined,
  transitions: Readonly<Record<string, TransitionProfile>>
): TransitionProfile | undefined {
  if (profileName === undefined) return undefined;
  if (!Object.hasOwn(transitions, profileName)) {
    throw Error(`Unknown transition "${profileName}"`);
  }
  return transitions[profileName];
}

function firstDefined<T>(values: readonly (T | undefined)[], fallback: T): T {
  for (const val of values) {
    if (val !== undefined) return val;
  }
  return fallback;
}

export function resolveTransition(
  patch: RigPatch | null,
  opts: RigTransitionOptions | undefined,
  transitions: Readonly<Record<string, TransitionProfile>>
): ResolvedTransition {
  const o = opts ?? {};
  const p = patch ?? {};
  const profile = lookupProfile(o.transition ?? p.transition, transitions) ?? {};
  const fade = assertFade(firstDefined([o.fade, p.fade, profile.fade], 0), "transition options");
  const quantize = assertQuantize(
    firstDefined([o.quantize, p.quantize, profile.quantize], "immediate"),
    "transition options"
  );
  const rawSteps = o.steps ?? profile.steps;
  const steps = rawSteps?.length ? rawSteps.map(validateStep) : null;
  return { fade, quantize, steps };
}

export function matchesTarget(action: DiffAction, target: TransitionTarget): boolean {
  if (action.kind === target) return true;
  if (action.kind === "inst") return target === `inst${action.slot}`;
  if (action.kind === "fx") return target === `fx${action.bus}`;
  return false;
}

const ACTION_PRIORITY: Record<DiffAction["kind"], number> = {
  sequence: 0,
  tempo: 10,
  loop: 20,
  key: 25,
  transpose: 30,
  inst: 40,
  drums: 50,
  fx: 60,
  set: 70,
};

function actionPriority(action: DiffAction): number {
  const base = ACTION_PRIORITY[action.kind];
  if (action.kind === "inst") return base + action.slot;
  if (action.kind === "fx") return base + (BUS_ORDER[action.bus] ?? 0);
  return base;
}

function sortActions(actions: readonly DiffAction[]): DiffAction[] {
  return [...actions].sort((a, b) => actionPriority(a) - actionPriority(b));
}

function appendUnclaimedAtZero(
  batches: ScheduledBatch[],
  unclaimed: DiffAction[],
  resolved: ResolvedTransition
): void {
  const compatible = batches.find(
    (b) => b.atBar === 0 && b.fade === resolved.fade && b.quantize === resolved.quantize
  );
  if (compatible) {
    compatible.actions = sortActions([...compatible.actions, ...unclaimed]);
    return;
  }
  batches.unshift({
    atBar: 0,
    actions: sortActions(unclaimed),
    fade: resolved.fade,
    quantize: resolved.quantize,
  });
}

function claimStepActions(
  actions: readonly DiffAction[],
  step: TransitionStep,
  claimed: Set<number>
): DiffAction[] {
  const matched: DiffAction[] = [];
  for (let i = 0; i < actions.length; i++) {
    if (claimed.has(i)) continue;
    if (step.apply.some((target) => matchesTarget(actions[i], target))) {
      claimed.add(i);
      matched.push(actions[i]);
    }
  }
  return matched;
}

function collectSwapBars(batches: readonly ScheduledBatch[]): Map<KnobOwner, number> {
  const swapBars = new Map<KnobOwner, number>();
  for (const batch of batches) {
    for (const action of batch.actions) {
      if (action.kind === "inst" && action.patch !== undefined) {
        swapBars.set(instOwner(action.slot), batch.atBar);
      } else if (action.kind === "fx") {
        swapBars.set(fxOwner(action.bus), batch.atBar);
      }
    }
  }
  return swapBars;
}

function splitDeferredSet(
  action: Extract<DiffAction, { kind: "set" }>,
  atBar: number,
  swapBars: ReadonlyMap<KnobOwner, number>
): { keep: Record<string, number>; deferred: Map<number, Record<string, number>> } {
  const keep: Record<string, number> = {};
  const deferred = new Map<number, Record<string, number>>();
  for (const [key, val] of Object.entries(action.values)) {
    const owner = action.owners?.[key];
    const reqBar = owner ? swapBars.get(owner) : undefined;
    if (reqBar !== undefined && reqBar > atBar) {
      let bucket = deferred.get(reqBar);
      if (!bucket) {
        bucket = {};
        deferred.set(reqBar, bucket);
      }
      bucket[key] = val;
    } else {
      keep[key] = val;
    }
  }
  return { keep, deferred };
}

function deferPendingOwnerKnobs(batches: ScheduledBatch[]): ScheduledBatch[] {
  const swapBars = collectSwapBars(batches);
  if (!swapBars.size) return batches;
  const extras: ScheduledBatch[] = [];
  for (const batch of batches) {
    const nextActions: DiffAction[] = [];
    for (const action of batch.actions) {
      if (action.kind !== "set") {
        nextActions.push(action);
        continue;
      }
      const { keep, deferred } = splitDeferredSet(action, batch.atBar, swapBars);
      if (Object.keys(keep).length > 0) nextActions.push({ kind: "set", values: keep });
      for (const [targetBar, values] of deferred) {
        extras.push({
          atBar: targetBar,
          actions: [{ kind: "set", values }],
          fade: batch.fade,
          quantize: batch.quantize,
        });
      }
    }
    batch.actions = nextActions;
  }
  return [...batches.filter((b) => b.actions.length > 0), ...extras];
}

function batchSortRank(batch: ScheduledBatch): number {
  return batch.actions.every((a) => a.kind === "set") ? 1 : 0;
}

function sortBatches(batches: ScheduledBatch[]): ScheduledBatch[] {
  return batches.sort((a, b) => a.atBar - b.atBar || batchSortRank(a) - batchSortRank(b));
}

export function planBatches(
  actions: readonly DiffAction[],
  resolved: ResolvedTransition
): ScheduledBatch[] {
  if (!actions.length) return [];
  if (!resolved.steps) {
    return [
      {
        atBar: 0,
        actions: sortActions(actions),
        fade: resolved.fade,
        quantize: resolved.quantize,
      },
    ];
  }
  const claimed = new Set<number>();
  const batches: ScheduledBatch[] = [];
  for (const step of [...resolved.steps].sort((a, b) => a.atBar - b.atBar)) {
    const matched = claimStepActions(actions, step, claimed);
    if (matched.length > 0) {
      batches.push({
        atBar: step.atBar,
        actions: sortActions(matched),
        fade: step.fade ?? resolved.fade,
        quantize: step.quantize ?? resolved.quantize,
      });
    }
  }
  const unclaimed = actions.filter((_, idx) => !claimed.has(idx));
  if (unclaimed.length > 0) appendUnclaimedAtZero(batches, unclaimed, resolved);
  return sortBatches(deferPendingOwnerKnobs(batches));
}

export function createTransitionScheduler(execute: StepExecutor): TransitionScheduler {
  let pending: ScheduledBatch[] = [];
  let elapsedBars = 0;

  return {
    schedule(actions, resolved) {
      const batches = planBatches(actions, resolved);
      const immediate = batches.filter((b) => b.atBar === 0);
      const future = batches.filter((b) => b.atBar > 0);
      pending = [];
      elapsedBars = 0;
      for (const batch of immediate) {
        execute(batch.actions, { fade: batch.fade, quantize: batch.quantize });
      }
      pending = future;
    },

    onBar() {
      if (!pending.length) return;
      elapsedBars += 1;
      const due = pending.filter((b) => b.atBar <= elapsedBars);
      pending = pending.filter((b) => b.atBar > elapsedBars);
      for (const batch of due) {
        execute(batch.actions, { fade: batch.fade, quantize: batch.quantize });
      }
    },

    cancel() {
      pending = [];
      elapsedBars = 0;
    },

    hasPending() {
      return pending.length > 0;
    },
  };
}
