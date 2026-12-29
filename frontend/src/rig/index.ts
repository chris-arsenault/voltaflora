import type {
  FxBus,
  InstrumentSlot,
  ResolvedKey,
  Synth,
  SynthOptions,
  TriggerSpec,
} from "../engine/synthTypes";
import type { LoopSpec, PatternSpec } from "./diff";
import type { BenchKind, RigPatch } from "./model";
import type { RigTransitionOptions } from "./scheduler";

export type {
  ActiveKey,
  DrumTrigger,
  KeySpec,
  NoteTrigger,
  RemapMode,
  ResolvedKey,
  ScaleName,
  TriggerDuration,
  TriggerQuantize,
  TriggerSpec,
} from "../engine/synthTypes";

export type RigOptions = SynthOptions;

export interface RigStateOptions extends RigTransitionOptions {
  keepLayers?: boolean;
}

export interface RigInstSnapshot {
  patch: string;
  notes: string;
  pattern: PatternSpec;
  key: ResolvedKey;
  transpose: number;
}

export interface RigDrumsSnapshot {
  beat: string;
  kit: string;
  pattern: PatternSpec;
}

export interface RigSlotsSnapshot {
  sequence: string;
  inst: Partial<Record<InstrumentSlot, RigInstSnapshot>>;
  drums: RigDrumsSnapshot;
  fx: Record<FxBus, string>;
}

export interface RigSnapshot {
  activeState: string | null;
  activeLayers: string[];
  playing: boolean;
  tempo: number;
  loop: LoopSpec;
  slots: RigSlotsSnapshot;
}

export interface RigList {
  bench: Record<BenchKind, string[]>;
  transitions: string[];
  states: string[];
  cues: string[];
  layers: string[];
}

export interface Rig {
  readonly synth: Synth;
  play(opts?: { fade?: number }): Promise<void>;
  play(initialState: string, opts?: { fade?: number }): Promise<void>;
  stop(opts?: { fade?: number }): void;
  dispose(): void;
  state(name: string, opts?: RigStateOptions): void;
  cue(name: string, opts?: RigTransitionOptions): void;
  layer(name: string, active: boolean, opts?: RigTransitionOptions): void;
  apply(patch: RigPatch, opts?: RigTransitionOptions): void;
  set(values: Readonly<Record<string, number>>, opts?: { fade?: number }): void;
  trigger(spec: TriggerSpec): void;
  snapshot(): RigSnapshot;
  list(): RigList;
}

export { createRig } from "./rig";
export type { RigTransitionOptions } from "./scheduler";
export {
  BENCH_KINDS,
  TRANSITION_TARGETS,
  cloneRig,
  emptyBench,
  emptyRig,
  hasRigContent,
  validateProjectRig,
  type BenchKind,
  type ProjectBench,
  type ProjectRig,
  type RigDrumsTarget,
  type RigInstTarget,
  type RigPatch,
  type TransitionProfile,
  type TransitionStep,
  type TransitionTarget,
} from "./model";
