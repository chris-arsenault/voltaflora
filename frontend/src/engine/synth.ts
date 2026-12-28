import type {
  Control,
  KnobRamp,
  MusicalControl,
  Quantize,
  SwapPayload,
  SwapScope,
} from "../audio/protocol";
import { WorkletRackSession } from "../audio/workletSession";
import { blankRack, prepare } from "../documents/documents";
import { extractInstrument, instrumentAt, instrumentCount } from "../library/multiInstrument";
import { expand } from "../sequencing/patterns";
import { consoleTrack } from "./consoleSplit";
import type { Session } from "./model";
import {
  assertFade,
  assertQuantize,
  buildDrumsPayload,
  buildInstNotesPayload,
  buildSequencePayload,
  collectControls,
  parseDocKind,
  parseDualDoc,
  resolvePatternOrder,
  type KnobTarget,
} from "./synthHelpers";

export type { Quantize };
export type MusicalQuantize = "immediate" | "beat" | "bar";
export type LoopQuantize = "immediate" | "bar" | "loop";
export type PatternQuantize = "immediate" | "bar";
export type FxBus = "A" | "B" | "C";
export type InstrumentSlot = 1 | 2 | 3 | 4;

export interface Transition {
  /** Total transition time in seconds. For swaps: fade/2 down, swap at silence, fade/2 up. */
  fade?: number;
  /** Musical boundary at which the swap takes effect. Default "immediate". */
  quantize?: Quantize;
}

export interface SynthOptions {
  /** Voltaflora 1 project or patch text. No audition phrase is added. */
  document: string;
  /** Optional host AudioContext to share with other audio or game SFX. */
  context?: AudioContext;
  /** Optional host AudioNode destination (defaults to context.destination). */
  destination?: AudioNode;
  sampleBaseUrl?: string;
  onStatusChange?: (running: boolean, error: string | null) => void;
  /** Fires on bar boundaries with the 1-indexed bar number. */
  onBar?: (bar: number) => void;
}

export interface InstrumentHandle {
  /** Swap this instrument's patch, notes, or both. */
  set(doc: string | { patch?: string; notes?: string }, opts?: Transition): void;
  /** Switch among melodic patterns already authored in the project (1..16, or 0 for rest). */
  setPattern(pattern: number | readonly number[], opts?: { quantize?: PatternQuantize }): void;
}

export interface DrumsHandle {
  /** Swap the drum beat (`drums`), pad sounds (`kit`), or both. */
  set(doc: string | { drums?: string; kit?: string }, opts?: Transition): void;
  /** Switch among drum patterns already authored in the project (1..16, or 0 for rest). */
  setPattern(pattern: number | readonly number[], opts?: { quantize?: PatternQuantize }): void;
}

export interface FxHandle {
  /** Swap this send bus with a Voltaflora `fx` document. */
  set(fxDoc: string, opts?: Transition): void;
}

export interface SequenceHandle {
  /** Swap the full arrangement (`sketch`) while keeping instruments and sends. */
  set(sketchDoc: string, opts?: Transition): void;
}

export interface Synth {
  play(opts?: { fade?: number }): Promise<void>;
  stop(opts?: { fade?: number }): void;
  dispose(): void;
  /** Normalized knob positions (0..1). Prefix instruments 2–4 with "2/", "3/", or "4/". */
  set(values: Readonly<Record<string, number>>, opts?: { fade?: number }): void;
  /** Swap the whole project (master dip-fade over `fade` seconds). */
  load(projectDoc: string, opts?: Transition): void;
  setTempo(bpm: number, opts?: { quantize?: MusicalQuantize }): void;
  setTranspose(
    semitones: number,
    opts?: { instrument?: InstrumentSlot; quantize?: MusicalQuantize }
  ): void;
  /** Set a 1-indexed inclusive loop region `[firstBar, lastBar]`, or `null` to clear. */
  setLoop(bars: readonly [number, number] | null, opts?: { quantize?: LoopQuantize }): void;
  instrument(slot: InstrumentSlot): InstrumentHandle;
  readonly drums: DrumsHandle;
  fx(bus: FxBus): FxHandle;
  readonly sequence: SequenceHandle;
}

const ALL_QUANTIZE: readonly Quantize[] = ["immediate", "beat", "bar", "loop"];
const MUSICAL_QUANTIZE: readonly MusicalQuantize[] = ["immediate", "beat", "bar"];
const LOOP_QUANTIZE: readonly LoopQuantize[] = ["immediate", "bar", "loop"];
const PATTERN_QUANTIZE: readonly PatternQuantize[] = ["immediate", "bar"];

class HeadlessSynth implements Synth {
  private session: Session;
  private targets: Map<string, KnobTarget>;
  private readonly runtime: WorkletRackSession;
  private disposed = false;
  private booted = false;
  private readonly transposeBySlot: [number, number, number, number] = [0, 0, 0, 0];

  readonly drums: DrumsHandle;
  readonly sequence: SequenceHandle;

  constructor(options: SynthOptions) {
    const initialDoc = parseDocKind(options.document, ["project", "patch"]);
    this.session = prepare(blankRack(), initialDoc).g;
    this.targets = collectControls(this.session);
    this.runtime = new WorkletRackSession(this.session, {
      audioOnly: true,
      context: options.context,
      destination: options.destination,
      sampleBaseUrl: options.sampleBaseUrl,
      onStatusChange: options.onStatusChange,
      onBar: options.onBar,
    });
    this.drums = {
      set: (doc, opts) => this.setDrums(doc, opts),
      setPattern: (pattern, opts) => this.setDrumPattern(pattern, opts),
    };
    this.sequence = {
      set: (sketchDoc, opts) => this.setSequence(sketchDoc, opts),
    };
  }

  private assertAlive(): void {
    if (this.disposed) throw Error("Synth disposed.");
  }

  private assertSlot(slot: InstrumentSlot): number {
    if (!Number.isInteger(slot) || slot < 1 || slot > 4) {
      throw Error("Instrument slot must be 1..4.");
    }
    const idx = slot - 1;
    if (idx >= instrumentCount(this.session)) {
      throw Error("Instrument " + slot + " is not present in this project.");
    }
    return idx;
  }

  private commitSwap(nextSession: Session, payload: SwapPayload): void {
    this.session = nextSession;
    this.targets = collectControls(this.session);
    this.runtime.sendSwap(payload, this.session);
  }

  private syncInitialTranspose(): void {
    const initial: MusicalControl[] = [];
    for (let i = 0; i < instrumentCount(this.session); i++) {
      if (this.transposeBySlot[i] !== 0) {
        initial.push({
          kind: "transpose",
          instrument: i,
          semitones: this.transposeBySlot[i],
          quantize: "immediate",
        });
      }
    }
    if (initial.length) this.runtime.sendMusical(initial);
  }

  async play(opts?: { fade?: number }): Promise<void> {
    this.assertAlive();
    const fade = assertFade(opts?.fade);
    await this.runtime.play(false, fade);
    if (!this.booted && !this.disposed) {
      this.booted = true;
      this.syncInitialTranspose();
    }
  }

  stop(opts?: { fade?: number }): void {
    this.runtime.stop(false, assertFade(opts?.fade));
  }

  dispose(): void {
    this.disposed = true;
    this.runtime.dispose();
  }

  set(values: Readonly<Record<string, number>>, opts?: { fade?: number }): void {
    this.assertAlive();
    const fade = assertFade(opts?.fade);
    const changes: Control[] = [];
    const ramps: KnobRamp[] = [];
    for (const [address, value] of Object.entries(values)) {
      const target = this.targets.get(address);
      if (!target) throw Error("Unknown or automated knob: " + address);
      if (!Number.isFinite(value)) throw Error("Invalid knob value: " + address);
      const position = Math.max(0, Math.min(1, value));
      if (target.node.p[target.key] !== position) {
        changes.push([target.index, "control", target.node.id, target.key, position]);
        ramps.push([target.index, target.node.id, target.key, position, fade]);
      }
    }
    if (!changes.length) return;
    for (const [index, , id, key, position] of changes) {
      const track = index ? this.session.layers[index - 1] : this.session;
      track.nodes.find((node) => node.id === id)!.p[key] = position;
    }
    if (fade > 0) this.runtime.setRamps(ramps);
    else this.runtime.setControls(changes);
  }

  load(projectDoc: string, opts?: Transition): void {
    this.assertAlive();
    const fade = assertFade(opts?.fade);
    const quantize = assertQuantize(opts?.quantize, ALL_QUANTIZE);
    const parsed = parseDocKind(projectDoc, ["project", "patch"]);
    const nextSession: Session = prepare(blankRack(), parsed).g;
    this.transposeBySlot.fill(0);
    this.commitSwap(nextSession, {
      scope: "project",
      fade,
      quantize,
      g: structuredClone(nextSession),
    });
  }

  setTempo(bpm: number, opts?: { quantize?: MusicalQuantize }): void {
    this.assertAlive();
    if (!Number.isFinite(bpm) || bpm < 35 || bpm > 250) {
      throw Error("Tempo must be between 35 and 250 BPM.");
    }
    const quantize = assertQuantize(opts?.quantize, MUSICAL_QUANTIZE);
    this.session.bpm = bpm;
    for (const layer of this.session.layers) layer.bpm = bpm;
    this.runtime.sendMusical([{ kind: "tempo", bpm, quantize }]);
  }

  setTranspose(
    semitones: number,
    opts?: { instrument?: InstrumentSlot; quantize?: MusicalQuantize }
  ): void {
    this.assertAlive();
    if (!Number.isFinite(semitones) || semitones < -48 || semitones > 48) {
      throw Error("Transpose must be between -48 and 48 semitones.");
    }
    const quantize = assertQuantize(opts?.quantize, MUSICAL_QUANTIZE);
    const instIdx = opts?.instrument !== undefined ? this.assertSlot(opts.instrument) : undefined;
    if (instIdx !== undefined) this.transposeBySlot[instIdx] = semitones;
    else this.transposeBySlot.fill(semitones);
    this.runtime.sendMusical([{ kind: "transpose", semitones, instrument: instIdx, quantize }]);
  }

  setLoop(bars: readonly [number, number] | null, opts?: { quantize?: LoopQuantize }): void {
    this.assertAlive();
    const quantize = assertQuantize(opts?.quantize, LOOP_QUANTIZE);
    if (bars === null) {
      delete this.session.loop;
      this.runtime.sendMusical([{ kind: "loop", loop: null, quantize }]);
      return;
    }
    const [first, last] = bars;
    const valid =
      bars.length === 2 &&
      Number.isInteger(first) &&
      Number.isInteger(last) &&
      first >= 1 &&
      first <= last &&
      last <= this.session.bars;
    if (!valid) {
      throw Error("Loop bars must be a 1-indexed inclusive [first, last] range within the song.");
    }
    const internal: [number, number] = [first - 1, last];
    this.session.loop = [internal[0], internal[1]];
    this.runtime.sendMusical([{ kind: "loop", loop: internal, quantize }]);
  }

  instrument(slot: InstrumentSlot): InstrumentHandle {
    this.assertAlive();
    this.assertSlot(slot);
    return {
      set: (doc, opts) => this.setInstrument(slot, doc, opts),
      setPattern: (pattern, opts) => this.setInstrumentPattern(slot, pattern, opts),
    };
  }

  private setInstrument(
    slot: InstrumentSlot,
    doc: string | { patch?: string; notes?: string },
    opts?: Transition
  ): void {
    this.assertAlive();
    const idx = this.assertSlot(slot);
    const fade = assertFade(opts?.fade);
    const quantize = assertQuantize(opts?.quantize, ALL_QUANTIZE);
    const { first: patchDoc, second: notesDoc } = parseDualDoc(doc, "patch", "notes");

    let nextSession = this.session;
    if (patchDoc) nextSession = prepare(nextSession, patchDoc, null, "A", null, idx).g;
    if (notesDoc) nextSession = prepare(nextSession, notesDoc, null, "A", null, idx).g;

    this.commitSwap(nextSession, {
      scope: `inst${idx}` as SwapScope,
      fade,
      quantize,
      ...(patchDoc ? { instPatch: extractInstrument(nextSession, idx) } : {}),
      ...(notesDoc ? { instNotes: buildInstNotesPayload(nextSession, idx) } : {}),
    });
  }

  private setInstrumentPattern(
    slot: InstrumentSlot,
    pattern: number | readonly number[],
    opts?: { quantize?: PatternQuantize }
  ): void {
    this.assertAlive();
    const idx = this.assertSlot(slot);
    const quantize = assertQuantize(opts?.quantize, PATTERN_QUANTIZE);
    const track = instrumentAt(this.session, idx);
    if (!track.patterns) throw Error("Instrument " + slot + " has no authored pattern bank.");
    const order = resolvePatternOrder(pattern, this.session.bars, track.patterns.bank);
    track.patterns.order = order;
    expand(track);
    this.runtime.sendMusical([{ kind: "instPattern", instrument: idx, order, quantize }]);
  }

  private setDrums(doc: string | { drums?: string; kit?: string }, opts?: Transition): void {
    this.assertAlive();
    const fade = assertFade(opts?.fade);
    const quantize = assertQuantize(opts?.quantize, ALL_QUANTIZE);
    const { first: drumsDoc, second: kitDoc } = parseDualDoc(doc, "drums", "kit");

    let nextSession = this.session;
    if (drumsDoc) nextSession = prepare(nextSession, drumsDoc).g;
    if (kitDoc) nextSession = prepare(nextSession, kitDoc).g;

    this.commitSwap(nextSession, {
      scope: "drums",
      fade,
      quantize,
      drums: buildDrumsPayload(nextSession),
    });
  }

  private setDrumPattern(
    pattern: number | readonly number[],
    opts?: { quantize?: PatternQuantize }
  ): void {
    this.assertAlive();
    const quantize = assertQuantize(opts?.quantize, PATTERN_QUANTIZE);
    if (!this.session.drumPatterns) {
      throw Error("This project has no authored drum pattern bank.");
    }
    const order = resolvePatternOrder(pattern, this.session.bars, this.session.drumPatterns.bank);
    this.session.drumPatterns.order = order;
    this.runtime.sendMusical([{ kind: "drumPattern", order, quantize }]);
  }

  fx(bus: FxBus): FxHandle {
    this.assertAlive();
    if (bus !== "A" && bus !== "B" && bus !== "C") {
      throw Error('FX bus must be "A", "B", or "C".');
    }
    return {
      set: (fxDoc, opts) => this.setFx(bus, fxDoc, opts),
    };
  }

  private setFx(bus: FxBus, fxDoc: string, opts?: Transition): void {
    this.assertAlive();
    const fade = assertFade(opts?.fade);
    const quantize = assertQuantize(opts?.quantize, ALL_QUANTIZE);
    const parsed = parseDocKind(fxDoc, ["fx"]);
    const nextSession: Session = prepare(this.session, parsed, null, "A", null, null, {
      kind: "send",
      bus,
    }).g;
    const con = consoleTrack(nextSession);
    this.commitSwap(nextSession, {
      scope: `fx${bus}` as SwapScope,
      fade,
      quantize,
      fxConsole: {
        nodes: structuredClone(con.nodes),
        wires: structuredClone(con.wires),
        mods: structuredClone(con.mods),
        lanes: structuredClone(con.lanes),
      },
    });
  }

  private setSequence(sketchDoc: string, opts?: Transition): void {
    this.assertAlive();
    const fade = assertFade(opts?.fade);
    const quantize = assertQuantize(opts?.quantize, ALL_QUANTIZE);
    const parsed = parseDocKind(sketchDoc, ["sketch"]);
    const nextSession: Session = prepare(this.session, parsed).g;
    this.commitSwap(nextSession, {
      scope: "sequence",
      fade,
      quantize,
      sequence: buildSequencePayload(nextSession),
    });
  }
}

/** Headless Voltaflora synth with smooth parameter fades, quantized musical controls, and dip-swaps. */
export function createSynth(options: SynthOptions): Synth {
  return new HeadlessSynth(options);
}
