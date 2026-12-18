import type { Session } from "../engine/model";
export type Focus = number | "sum" | null;
export type Knob = [id: string, key: string, value: number, focus?: Focus];
export type Change =
  | [track: number, action: "control", id: string, key: string, value: number]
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
}
export interface RackCommand {
  g?: Session;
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
  display?: Record<string, unknown>;
  disturb?: [string, number, Focus?];
}
export interface RackConnection {
  port: { postMessage(message: RackCommand): void };
}
