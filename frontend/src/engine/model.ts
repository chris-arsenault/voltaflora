import type { ProjectRig } from "../rig/model";

// Socket names and module IDs belong to the document format. Plugin data is
// extensible, while the graph edges and normalized controls have fixed shapes.
export type Wire = [source: string, destination: string];
export type Parameter = [
  minimum: number,
  maximum: number,
  initial: number,
  unit: string,
  integer?: number,
  scale?: string,
];
export interface ModuleNode {
  id: string;
  t: string;
  p: Record<string, number>;
  scope: string;
  [setting: string]: any;
}
export interface Mapping {
  src: string;
  dest: string;
  depth: number;
  curve: number;
  [setting: string]: any;
}
export interface Lane {
  dest: string;
  on: boolean;
  points: number[][];
  shape: string;
  [setting: string]: any;
}
export interface Patch {
  name: string;
  /** Seedbank address of the patch this one was loaded from. */
  from?: string;
  nodes: ModuleNode[];
  wires: Wire[];
  mods: Mapping[];
  lanes: Lane[][];
  [field: string]: any;
}
export interface Session extends Patch {
  bpm: number;
  volume: number;
  bars: number;
  meter: number[];
  clip: boolean;
  key?: { root: number; scale: string };
  notes: Note[][];
  layers: Session[];
  drums: DrumRow[];
  rig?: ProjectRig;
}
export type Note = [
  start: number,
  pitch: number,
  length: number,
  velocity: number,
  expression?: Record<string, any>,
];
export interface DrumRow {
  sound: number;
  division: string;
  hits: number[];
  [field: string]: any;
}
export interface Signal {
  v: number;
  [field: string]: any;
}
export interface KernelContext {
  n: ModuleNode;
  p: Record<string, number>;
  s: Record<string, any>;
  sr: number;
  r: Record<string, Signal>;
  o: Record<string, Signal>;
  host: any;
  family?: any;
  sink?: any;
}
export interface ModuleDefinition {
  name: string;
  description: string;
  inputs: Record<string, string[]>;
  outputs: Record<string, string>;
  params: Record<string, Parameter>;
  trace: import("./dsp/types").TracedModuleFn;
  [field: string]: any;
}
