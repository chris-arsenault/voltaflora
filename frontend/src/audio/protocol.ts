import type { Lane, Mapping, ModuleNode, Patch, Session, Wire } from "../engine/model";
import type { SessionPrograms } from "../engine/programs";
import type { Quantize } from "../engine/synthTypes";
export type { Quantize };
export type TriggerQuantize = "immediate" | "1/16" | "1/8" | "beat" | "bar";
export type InstrumentFocus = `inst:${0 | 1 | 2 | 3}`;
export type Focus = number | "sum" | InstrumentFocus | null;
export type SwapScope =
  "project" | "sequence" | "drums" | "inst0" | "inst1" | "inst2" | "inst3" | "fxA" | "fxB" | "fxC";

export function instrumentFocus(index: number): Focus {
  if (index <= 0) return null;
  return ("inst:" + Math.min(3, Math.trunc(index))) as InstrumentFocus;
}

export function focusInstrumentIndex(focus: Focus): number | null {
  if (focus === null) return 0;
  if (typeof focus === "string" && /^inst:[0-3]$/.test(focus)) {
    return Number(focus.slice(5));
  }
  return null;
}

export type Knob = [id: string, key: string, value: number, focus?: Focus];
export type Control = [track: number, action: "control", id: string, key: string, value: number];
export type KnobRamp = [
  track: number,
  id: string,
  key: string,
  target: number,
  durationSec: number,
];
export type Change =
  | Control
  | [track: number, action: "depth", route: number, value: number]
  | [track: number, action: "node", node: number, key: string, value: unknown]
  | [track: number, action: "field", key: string, value: unknown];

export interface MusicalControl {
  kind: "tempo" | "transpose" | "key" | "loop" | "instPattern" | "drumPattern";
  quantize?: Quantize;
  bpm?: number;
  semitones?: number;
  key?: { root: number; scale: string } | null;
  fromKey?: { root: number; scale: string };
  remapMode?: "degree" | "nearest";
  instrument?: number;
  loop?: [number, number] | null;
  order?: number[];
}

export type TriggerPayload =
  | {
      kind: "note";
      instrument: number;
      degrees?: number[];
      octave?: number;
      pitches?: number[];
      inKey?: boolean;
      velocity: number;
      durationSec?: number;
      durationSixteenths?: number;
      quantize: TriggerQuantize;
    }
  | {
      kind: "drum";
      pad: number;
      velocity: number;
      quantize: TriggerQuantize;
    };

export interface SwapPayload {
  scope: SwapScope;
  fade: number;
  quantize: Quantize;
  g?: Session;
  instPatch?: Patch;
  instNotes?: {
    notes?: Session["notes"][0];
    patterns?: Session["patterns"];
    clip?: boolean;
    bars?: number;
    meter?: number[];
    offset?: number;
    repeats?: number;
    notesName?: string;
    key?: { root: number; scale: string };
    gen?: Session["gen"];
  };
  drums?: {
    drums?: Session["drums"];
    drumPatterns?: Session["drumPatterns"];
    kit?: Session["kit"];
    bars?: number;
    meter?: number[];
    drumsName?: string;
  };
  fxConsole?: {
    nodes: ModuleNode[];
    wires: Wire[];
    mods: Mapping[];
    lanes: Lane[][];
  };
  sequence?: {
    bpm: number;
    bars: number;
    meter: number[];
    swing?: Session["swing"];
    loop?: Session["loop"];
    drums: Session["drums"];
    drumPatterns?: Session["drumPatterns"];
    tracks: Array<{
      notes: Session["notes"][0];
      patterns?: Session["patterns"];
      clip: boolean;
      offset?: number;
      repeats?: number;
      notesName?: string;
      key?: { root: number; scale: string };
      gen?: Session["gen"];
    }>;
  };
  programs?: SessionPrograms;
}
export interface Recording {
  left: Float32Array;
  right: Float32Array;
  rate: number;
}
export interface Preview {
  pitch: number;
  velocity: number;
  instrument?: number;
}
export interface RackCommand {
  g?: Session;
  /** Newly compiled parts for `g` or `changes`; parts left out keep their current program. */
  programs?: SessionPrograms;
  changes?: Change[];
  ramps?: KnobRamp[];
  musical?: MusicalControl[];
  triggers?: TriggerPayload[];
  swap?: SwapPayload;
  fade?: number;
  bank?: string;
  data?: Recording;
  retainBanks?: string[];
  mode?: number;
  run?: boolean;
  reset?: boolean;
  seek?: number;
  knob?: Knob;
  preview?: Preview;
  tap?: { key: string; id: number; focus: Focus } | null;
  focusPad?: Focus;
  scratchInstrument?: number;
  display?: Record<string, unknown>;
  disturb?: [string, number, Focus?];
}
export interface RackConnection {
  readonly context: { readonly sampleRate: number };
  port: { postMessage(message: RackCommand): void };
}
