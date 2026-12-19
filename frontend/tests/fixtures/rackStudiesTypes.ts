export interface RackBuilderApi {
  module: (
    type: string,
    params?: Record<string, number>,
    inputs?: Record<string, string>,
    seq?: Record<string, unknown> | null,
    extra?: Record<string, unknown>
  ) => string;
  wire: (src: string, dst: string) => void;
  map: (src: string, dest: string, depth: number) => void;
  env: (values: [number, number, number, number], gateSocket: string) => string;
  lfo: (rate: number, phase?: number) => string;
}

export interface RackStudySpec {
  group: string;
  name: string;
  desc: string;
  tags: string[];
  rack: (api: RackBuilderApi) => string;
  style?: string;
  meta?: string;
  voices?: number;
  unison?: [number, number];
  fx?: Array<[string, number, Record<string, number>]>;
}

export const key = "note.Pitch";
export const attack = "note.Trigger";
export const gate = "note.Gate";
export const velocity = "note.Velocity";

export function sustain(
  m: RackBuilderApi["module"],
  env: RackBuilderApi["env"],
  signal: string,
  level = 0.72,
  release = 210
): string {
  const CV = env([6, 60, 1, release], gate);
  return m("vca", { Level: level }, { In: signal, CV }) + ".Out";
}

export function lane(values: number[]): number[] {
  return Array.from({ length: 32 }, (_, i) => values[i % values.length]);
}

export function sequence(
  m: RackBuilderApi["module"],
  pitches: number[],
  inputs: Record<string, string>,
  options: Record<string, unknown> = {}
): string {
  return m(
    "stepseq",
    { Width: 0.58 },
    { Root: key, Run: gate, ...inputs },
    { mode: "Retrigger", length: pitches.length, pitch: lane(pitches), ...options }
  );
}

export function makeStudy(
  group: string,
  name: string,
  desc: string,
  tags: string,
  rack: (api: RackBuilderApi) => string,
  options: Omit<RackStudySpec, "group" | "name" | "desc" | "tags" | "rack"> = {}
): RackStudySpec {
  return { group, name, desc, tags: tags.split(" "), rack, ...options };
}
