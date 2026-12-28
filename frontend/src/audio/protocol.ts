import type { Session } from "../engine/model";
import type { SessionPrograms } from "../engine/programs";
export type InstrumentFocus = `inst:${0 | 1 | 2 | 3}`;
export type Focus = number | "sum" | InstrumentFocus | null;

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
export type Change =
  | Control
  | [track: number, action: "depth", route: number, value: number]
  | [track: number, action: "node", node: number, key: string, value: unknown]
  | [track: number, action: "field", key: string, value: unknown];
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
