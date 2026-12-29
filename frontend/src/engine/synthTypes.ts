import type { TriggerQuantize } from "../audio/protocol";
import type { KeySpec, RemapMode, ResolvedKey, ScaleName } from "../sequencing/keyMap";

export type { KeySpec, RemapMode, ResolvedKey, ScaleName, TriggerQuantize };

export type Quantize = "immediate" | "beat" | "bar" | "loop";
export type MusicalQuantize = "immediate" | "beat" | "bar";
export type LoopQuantize = "immediate" | "bar" | "loop";
export type PatternQuantize = "immediate" | "bar";
export type FxBus = "A" | "B" | "C";
export type InstrumentSlot = 1 | 2 | 3 | 4;
export type TriggerDuration = number | "1/16" | "1/8" | "1/4" | "1/2" | "1/1";

export interface NoteTrigger {
  instrument?: InstrumentSlot;
  degree?: number | readonly number[];
  octave?: number;
  pitch?: number | string | readonly (number | string)[];
  inKey?: boolean;
  velocity?: number;
  duration?: TriggerDuration;
  quantize?: TriggerQuantize;
}

export interface DrumTrigger {
  drum: number | string;
  velocity?: number;
  quantize?: TriggerQuantize;
}

export type TriggerSpec = NoteTrigger | DrumTrigger;

export interface ActiveKey extends ResolvedKey {
  transpose: number;
}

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
  /** Fires on beat boundaries with the 1-indexed beat and bar numbers. */
  onBeat?: (beat: number, bar: number) => void;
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
  /** Remap playback into a target key/scale, or pass `null` to restore the track's source key. */
  setKey(
    key: KeySpec | null,
    opts?: {
      from?: KeySpec;
      instrument?: InstrumentSlot;
      quantize?: MusicalQuantize;
      mode?: RemapMode;
    }
  ): void;
  /** Return the active key/scale and transpose offset for an instrument slot (defaults to 1). */
  getKey(instrument?: InstrumentSlot): ActiveKey;
  /** Fire a quantized or immediate key-aware melodic note/chord or drum hit. */
  trigger(spec: TriggerSpec): void;
  /** Set a 1-indexed inclusive loop region `[firstBar, lastBar]`, or `null` to clear. */
  setLoop(bars: readonly [number, number] | null, opts?: { quantize?: LoopQuantize }): void;
  instrument(slot: InstrumentSlot): InstrumentHandle;
  readonly drums: DrumsHandle;
  fx(bus: FxBus): FxHandle;
  readonly sequence: SequenceHandle;
}
