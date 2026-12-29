import { blankRack, prepare } from "../documents/documents";
import { describe, readDocument } from "../documents/recipe";
import { cloneData } from "../engine/clone";
import type { Session } from "../engine/model";
import { createSynth } from "../engine/synth";
import type {
  InstrumentSlot,
  Quantize,
  ResolvedKey,
  Synth,
  SynthOptions,
  TriggerSpec,
} from "../engine/synthTypes";
import { assertPatchSlots, buildBaseline, buildBenchMeta } from "./baseline";
import * as diff from "./diff";
import { BENCH_KINDS, cloneRig, emptyRig, validateProjectRig } from "./model";
import type { BenchKind, ProjectRig, RigPatch } from "./model";
import * as sched from "./scheduler";
import type { Rig, RigInstSnapshot, RigList, RigOptions, RigSnapshot, RigStateOptions } from ".";

const docOrBase = (id: string, base: string, map: Record<string, string>) =>
  id === "$base" ? base : map[id];

function clearSupersededManualKnobs(
  manualKnobs: Record<string, number>,
  patch: RigPatch | null
): void {
  for (const key of Object.keys(patch?.set ?? {})) delete manualKnobs[key];
}

function parsePlayArgs(
  stateOrOpts?: string | { fade?: number },
  maybeOpts?: { fade?: number }
): { initial?: string; playOpts?: { fade?: number } } {
  return typeof stateOrOpts === "string"
    ? { initial: stateOrOpts, playOpts: maybeOpts }
    : { playOpts: stateOrOpts };
}

class RigController implements Rig {
  readonly synth: Synth;
  private readonly rig: ProjectRig;
  private readonly baseline: diff.RigBaseline;
  private readonly ctx: diff.RigContext;
  private readonly live: diff.RigStageState;
  private readonly scheduler: sched.TransitionScheduler;
  private readonly sketchSessions = new Map<string, Session>();
  private defaultKitDoc: string | null = null;
  private activeState: string | null = null;
  private appliedCues: RigPatch[] = [];
  private activeLayers: string[] = [];
  private manualKnobs: Record<string, number> = {};
  private playing = false;
  private stopping = false;
  private disposed = false;
  private playEpoch = 0;

  constructor(options: RigOptions, synthFactory: (opts: SynthOptions) => Synth) {
    const parsed = readDocument(options.document) as { kind?: string };
    if (parsed.kind !== "project") throw Error("createRig requires a Voltaflora project document.");
    const session = prepare(blankRack(), parsed).g;
    this.rig = session.rig ? cloneRig(session.rig) : emptyRig();
    this.baseline = buildBaseline(session);
    this.ctx = {
      base: this.baseline,
      meta: buildBenchMeta(this.rig.bench, this.baseline.instCount),
    };
    this.live = diff.createBaseStage(this.ctx);
    this.scheduler = sched.createTransitionScheduler((actions, opts) =>
      actions.forEach((a) => this.executeAction(a, opts))
    );
    this.synth = synthFactory({
      ...options,
      onBar: (bar) => {
        this.scheduler.onBar();
        options.onBar?.(bar);
      },
      onStatusChange: (running, error) => {
        this.playing = running;
        if (!running) this.stopping = false;
        options.onStatusChange?.(running, error);
      },
    });
  }

  private assertAlive(): void {
    if (this.disposed) throw Error("Rig disposed.");
  }

  private getSketch(seqId: string): Session {
    const cached = this.sketchSessions.get(seqId);
    if (cached) return cached;
    const built = prepare(blankRack(), readDocument(this.rig.bench.sketch[seqId])).g;
    this.sketchSessions.set(seqId, built);
    return built;
  }

  private resolveNotes(slot: InstrumentSlot, ref: string | null, seqId: string): string {
    if (ref === "$base" || (ref === null && seqId === "$base")) {
      return this.baseline.inst[slot]!.notes;
    }
    if (ref !== null) return this.rig.bench.notes[ref];
    const s = this.getSketch(seqId);
    if (slot <= 1 + (s.layers?.length ?? 0)) {
      return describe(s, "notes", undefined, null, "A", slot - 1);
    }
    return describe(Object.assign(blankRack(), { bars: s.bars, meter: [...s.meter] }), "notes");
  }

  private resolveBeat(ref: string | null, seqId: string): string {
    if (ref === "$base" || (ref === null && seqId === "$base")) return this.baseline.drums.beat;
    return ref !== null ? this.rig.bench.drums[ref] : describe(this.getSketch(seqId), "drums");
  }

  private resolveKit(kitRef: string): string {
    if (kitRef !== "$base") return this.rig.bench.kit[kitRef];
    return this.baseline.drums.kit ?? (this.defaultKitDoc ??= describe(blankRack(), "kit"));
  }

  private executeInst(
    a: Extract<diff.DiffAction, { kind: "inst" }>,
    opts: { fade: number; quantize: Quantize }
  ): void {
    const handle = this.synth.instrument(a.slot);
    const patch =
      a.patch && docOrBase(a.patch, this.baseline.inst[a.slot]!.patch, this.rig.bench.patch);
    const notes =
      a.notes !== undefined ? this.resolveNotes(a.slot, a.notes, a.sequence ?? "$base") : undefined;
    if (patch || notes) {
      handle.set({ ...(patch ? { patch } : {}), ...(notes ? { notes } : {}) }, opts);
    }
    if (a.pattern !== undefined) {
      handle.setPattern(a.pattern, { quantize: sched.toPatternQuantize(opts.quantize) });
    }
  }

  private executeDrums(
    a: Extract<diff.DiffAction, { kind: "drums" }>,
    opts: { fade: number; quantize: Quantize }
  ): void {
    const drums =
      a.beat !== undefined ? this.resolveBeat(a.beat, a.sequence ?? "$base") : undefined;
    const kit = a.kit ? this.resolveKit(a.kit) : undefined;
    if (drums || kit) {
      this.synth.drums.set({ ...(drums ? { drums } : {}), ...(kit ? { kit } : {}) }, opts);
    }
    if (a.pattern !== undefined) {
      this.synth.drums.setPattern(a.pattern, { quantize: sched.toPatternQuantize(opts.quantize) });
    }
  }

  private executeMedia(
    a: Extract<diff.DiffAction, { kind: "inst" | "drums" | "fx" | "set" }>,
    opts: { fade: number; quantize: Quantize }
  ): void {
    if (a.kind === "inst") this.executeInst(a, opts);
    else if (a.kind === "drums") this.executeDrums(a, opts);
    else if (a.kind === "fx") {
      this.synth.fx(a.bus).set(docOrBase(a.id, this.baseline.fx[a.bus], this.rig.bench.fx), opts);
    } else this.synth.set(a.values, { fade: opts.fade });
  }

  private executeAction(a: diff.DiffAction, opts: { fade: number; quantize: Quantize }): void {
    if (a.kind === "sequence") {
      this.synth.sequence.set(docOrBase(a.id, this.baseline.sequence, this.rig.bench.sketch), opts);
    } else if (a.kind === "tempo") {
      this.synth.setTempo(a.bpm, { quantize: sched.toMusicalQuantize(opts.quantize) });
    } else if (a.kind === "loop") {
      this.synth.setLoop(a.bars, { quantize: sched.toLoopQuantize(opts.quantize) });
    } else if (a.kind === "key") {
      this.synth.setKey(a.key, {
        ...(a.slot !== "all" ? { instrument: a.slot } : {}),
        quantize: sched.toMusicalQuantize(opts.quantize),
      });
    } else if (a.kind === "transpose") {
      this.synth.setTranspose(a.semitones, {
        ...(a.slot !== "all" ? { instrument: a.slot } : {}),
        quantize: sched.toMusicalQuantize(opts.quantize),
      });
    } else this.executeMedia(a, opts);
    diff.applyActionToLive(this.live, a, this.ctx);
  }

  private transition(
    source: RigPatch | null,
    opts: sched.RigTransitionOptions | undefined,
    commit: () => void
  ): void {
    if (source) assertPatchSlots(source, this.baseline.instCount);
    const rawResolved = sched.resolveTransition(source, opts, this.rig.transitions);
    const resolved =
      !this.playing || this.stopping
        ? { fade: rawResolved.fade, quantize: rawResolved.quantize, steps: null }
        : rawResolved;
    const prev = {
      activeState: this.activeState,
      appliedCues: [...this.appliedCues],
      activeLayers: [...this.activeLayers],
      manualKnobs: { ...this.manualKnobs },
    };
    commit();
    try {
      const statePatch =
        this.activeState && this.activeState !== "$base" ? this.rig.states[this.activeState] : null;
      const layers = this.activeLayers.map((name) => this.rig.layers[name]);
      const target = diff.composeTargetState(
        this.ctx,
        statePatch,
        this.appliedCues,
        layers,
        this.manualKnobs
      );
      this.scheduler.schedule(diff.computeRigDiff(this.live, target, this.ctx), resolved);
    } catch (err) {
      this.activeState = prev.activeState;
      this.appliedCues = prev.appliedCues;
      this.activeLayers = prev.activeLayers;
      this.manualKnobs = prev.manualKnobs;
      throw err;
    }
  }

  async play(
    stateOrOpts?: string | { fade?: number },
    maybeOpts?: { fade?: number }
  ): Promise<void> {
    this.assertAlive();
    const { initial, playOpts } = parsePlayArgs(stateOrOpts, maybeOpts);
    if (this.playing && !this.stopping) {
      if (initial !== undefined) {
        this.state(initial, playOpts?.fade !== undefined ? { fade: playOpts.fade } : undefined);
      }
      return;
    }
    this.stopping = false;
    if (initial !== undefined) {
      this.state(initial, { fade: 0, quantize: "immediate", steps: [] });
    }
    const token = ++this.playEpoch;
    await this.synth.play(playOpts);
    if (!this.disposed && token === this.playEpoch) this.playing = true;
  }

  stop(opts?: { fade?: number }): void {
    this.playEpoch++;
    this.scheduler.cancel();
    this.synth.stop(opts);
    if (opts?.fade && opts.fade > 0) this.stopping = true;
    else {
      this.stopping = false;
      this.playing = false;
    }
  }

  dispose(): void {
    this.playEpoch++;
    this.scheduler.cancel();
    this.stopping = false;
    this.playing = false;
    this.disposed = true;
    this.synth.dispose();
  }

  state(name: string, opts?: RigStateOptions): void {
    this.assertAlive();
    if (name !== "$base" && !Object.hasOwn(this.rig.states, name)) {
      throw Error(`Unknown rig state "${name}"`);
    }
    const patch = name === "$base" ? null : this.rig.states[name];
    this.transition(patch, opts, () => {
      this.activeState = name;
      this.appliedCues = [];
      this.manualKnobs = {};
      if (!opts?.keepLayers) this.activeLayers = [];
    });
  }

  cue(name: string, opts?: sched.RigTransitionOptions): void {
    this.assertAlive();
    if (!Object.hasOwn(this.rig.cues, name)) throw Error(`Unknown rig cue "${name}"`);
    const patch = this.rig.cues[name];
    this.transition(patch, opts, () => {
      clearSupersededManualKnobs(this.manualKnobs, patch);
      this.appliedCues.push(patch);
    });
  }

  layer(name: string, active: boolean, opts?: sched.RigTransitionOptions): void {
    this.assertAlive();
    if (!Object.hasOwn(this.rig.layers, name)) throw Error(`Unknown rig layer "${name}"`);
    const patch = this.rig.layers[name];
    assertPatchSlots(patch, this.baseline.instCount);
    sched.resolveTransition(patch, opts, this.rig.transitions);
    const exists = this.activeLayers.includes(name);
    if (active === exists) return;
    this.transition(patch, opts, () => {
      clearSupersededManualKnobs(this.manualKnobs, patch);
      if (active) this.activeLayers.push(name);
      else this.activeLayers = this.activeLayers.filter((n) => n !== name);
    });
  }

  apply(patch: RigPatch, opts?: sched.RigTransitionOptions): void {
    this.assertAlive();
    validateProjectRig({
      bench: this.rig.bench,
      transitions: this.rig.transitions,
      states: {},
      cues: { apply: patch },
      layers: {},
    });
    const cloned = cloneData(patch);
    this.transition(cloned, opts, () => {
      clearSupersededManualKnobs(this.manualKnobs, cloned);
      this.appliedCues.push(cloned);
    });
  }

  set(values: Readonly<Record<string, number>>, opts?: { fade?: number }): void {
    this.assertAlive();
    this.synth.set(values, opts);
    for (const [k, v] of Object.entries(values)) {
      const clamped = Math.max(0, Math.min(1, v));
      this.live.knobs[k] = clamped;
      this.manualKnobs[k] = clamped;
    }
  }

  trigger(spec: TriggerSpec): void {
    this.assertAlive();
    this.synth.trigger(spec);
  }

  private resolveSlotSourceKey(slot: InstrumentSlot): ResolvedKey {
    const notesRef = this.live.inst[slot]!.notes;
    if (notesRef === "$base" || (notesRef === null && this.live.sequence === "$base")) {
      return this.baseline.inst[slot]!.sourceKey;
    }
    if (notesRef !== null) {
      return this.ctx.meta.notesKeys[notesRef] ?? this.baseline.inst[slot]!.sourceKey;
    }
    return (
      this.ctx.meta.sketch[this.live.sequence]?.instKeys[slot] ??
      this.baseline.inst[slot]!.sourceKey
    );
  }

  snapshot(): RigSnapshot {
    const inst = Object.fromEntries(
      diff.slotsOf(this.baseline.instCount).map((slot) => {
        const e = this.live.inst[slot]!;
        const activeKey = this.live.key[slot] ?? this.resolveSlotSourceKey(slot);
        return [
          slot,
          {
            patch: e.patch,
            notes: e.notes ?? this.live.sequence,
            pattern: diff.clonePattern(e.pattern),
            key: { root: activeKey.root, scale: activeKey.scale },
            transpose: this.live.transpose[slot] ?? 0,
          },
        ];
      })
    ) as Partial<Record<InstrumentSlot, RigInstSnapshot>>;
    const d = this.live.drums;
    return {
      activeState: this.activeState,
      activeLayers: [...this.activeLayers],
      playing: this.playing,
      tempo: this.live.tempo,
      loop: diff.cloneLoop(this.live.loop),
      slots: {
        sequence: this.live.sequence,
        inst,
        drums: {
          beat: d.beat ?? this.live.sequence,
          kit: d.kit,
          pattern: diff.clonePattern(d.pattern),
        },
        fx: { ...this.live.fx },
      },
    };
  }

  list(): RigList {
    const bench = Object.fromEntries(BENCH_KINDS.map((k) => [k, Object.keys(this.rig.bench[k])]));
    return {
      bench: bench as Record<BenchKind, string[]>,
      transitions: Object.keys(this.rig.transitions),
      states: Object.keys(this.rig.states),
      cues: Object.keys(this.rig.cues),
      layers: Object.keys(this.rig.layers),
    };
  }
}

export const createRigWithSynth = (
  options: RigOptions,
  synthFactory: (opts: SynthOptions) => Synth
): Rig => new RigController(options, synthFactory);

/** Dynamic modular rig orchestrator layered over Voltaflora's headless Synth. */
export const createRig = (options: RigOptions): Rig => createRigWithSynth(options, createSynth);
