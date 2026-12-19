import type { ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleNode } from "../engine/model";
import {
  traceAllocator,
  traceDivider,
  traceProjectClock,
  traceSteps,
  traceTranceGateSeq,
} from "./seqTraces";

export const times: Record<string, number> = {
  Bar: 0,
  Beat: 0,
  "1/1": 16,
  "1/2": 8,
  "1/4": 4,
  "1/8": 2,
  "1/16": 1,
  "1/32": 0.5,
  "1/64": 0.25,
};
for (const k of Object.keys(times)) {
  if (times[k]) {
    times[k + "."] = times[k] * 1.5;
    times[k + "T"] = (times[k] * 2) / 3;
  }
}

export const directions = ["Forward", "Reverse", "Pendulum", "Random", "Walk"];
export const modes = ["Free", "Gated", "Retrigger", "One-shot"];
export const kinds = [
  "audio",
  "stereo",
  "cv",
  "pitch",
  "velocity",
  "gate",
  "trigger",
  "integer",
  "hz",
];
export const orders = ["Up", "Down", "Up-down", "Played", "Random", "Chord"];
export const steals = ["Oldest", "Lowest", "Quietest"];

export const ranges: Record<string, number[]> = {
  pitch: [-24, 24, 0],
  gate: [0, 3, 1],
  velocity: [0, 1, 0.8],
  accent: [0, 1, 0],
  slide: [0, 1, 0],
  chance: [0, 1, 1],
  ratchet: [1, 8, 1],
  a: [-1, 1, 0],
  b: [-1, 1, 0],
  cv: [-1, 1, 0],
  curve: [0, 2, 0],
  mask: [0, 1, 1],
};

export const lanes: Record<string, string> = {
  stepseq: "pitch gate velocity accent slide chance ratchet a b",
  cartesian: "pitch gate a",
  cvseq: "cv curve",
  arp: "mask",
  trancegate: "velocity gate",
};

export const lengths: Record<string, number> = {
  stepseq: 32,
  cartesian: 64,
  cvseq: 64,
  arp: 32,
  trancegate: 32,
};

const TRANCE_PATTERN = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1];

const SIMPLE_SEQ_DEFAULTS: Record<string, () => Record<string, unknown>> = {
  busclock: () => ({ rate: "Bar", swing: true, loop: false }),
  divider: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    ratio: [4, 2, 1, -2, -3, -4, -8, -16],
    offset: Array(8).fill(0),
  }),
  allocator: () => ({ steal: "Oldest" }),
  seqswitch: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    count: 4,
    kind: "audio",
    reverse: false,
  }),
  trancegate: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    length: 16,
    velocity: Array(32).fill(0.85),
    gate: Array.from({ length: 32 }, (_, i) => TRANCE_PATTERN[i % 16]),
  }),
};

const LANE_SEQ_BASES: Record<string, () => Record<string, unknown>> = {
  stepseq: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    length: 8,
    mode: "Free",
    relative: true,
  }),
  cartesian: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    size: 4,
    yRate: "1/4",
    yDirection: "Forward",
    relative: true,
  }),
  cvseq: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    length: 8,
    bipolar: true,
  }),
  arp: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    length: 8,
    order: "Up",
    latch: false,
    retrigger: true,
  }),
};

export function sequenceDefaults(t: string) {
  if (Object.hasOwn(SIMPLE_SEQ_DEFAULTS, t)) return SIMPLE_SEQ_DEFAULTS[t]();
  if (!Object.hasOwn(LANE_SEQ_BASES, t)) return;
  const q: Record<string, unknown> = LANE_SEQ_BASES[t]();
  for (const key of lanes[t].split(" ")) q[key] = Array(lengths[t]).fill(ranges[key][2]);
  return q;
}

export const settingChoices: Record<string, Array<string | number>> = {
  rate: Object.keys(times),
  yRate: Object.keys(times),
  direction: directions,
  yDirection: directions,
  mode: modes,
  order: orders,
  kind: kinds,
  steal: steals,
  size: [4, 8],
};

export const wholeLanes = ["gate", "slide", "ratchet", "mask", "curve", "pitch"];

function validInt(v: unknown, min: number, max: number): boolean {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

function validLaneArray(k: string, x: unknown, expectedLen: number): boolean {
  if (!Array.isArray(x) || x.length !== expectedLen) return false;
  return x.every((v) => {
    if (k === "ratio") return validInt(v, -32, 32) && v !== 0;
    if (k === "offset") return typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1;
    const [lo, hi] = ranges[k];
    return (
      typeof v === "number" &&
      Number.isFinite(v) &&
      v >= lo &&
      v <= hi &&
      (!wholeLanes.includes(k) || Number.isInteger(v))
    );
  });
}

export function validateSequence(n: ModuleNode): void {
  const q = n.seq;
  const d = sequenceDefaults(n.t);
  if (!d) {
    if (q !== undefined) throw Error("Unexpected sequencer configuration");
    return;
  }
  if (!q || Object.keys(q).some((k) => !Object.hasOwn(d, k))) {
    throw Error("Unknown " + n.t + " option");
  }
  for (const [k, value] of Object.entries(d)) {
    const x = q[k];
    let ok = typeof x === typeof value;
    if (settingChoices[k]) ok = settingChoices[k].includes(x as string | number);
    if (k === "length") ok = validInt(x, 1, lengths[n.t]);
    if (k === "count") ok = validInt(x, 2, 8);
    if (Array.isArray(value)) ok = validLaneArray(k, x, value.length);
    if (!ok) throw Error("Invalid " + n.t + " " + k);
  }
}

const pulse = ["trigger", "gate"];
const address = ["integer", "cv"];
const clock = { Clock: pulse, Reset: pulse };
const transport = { ...clock, Run: ["gate"], Address: address };
const root = { Root: ["pitch"], Offset: ["cv", "integer"] };
const note = { Pitch: "pitch", Gate: "gate", Trigger: "trigger", Velocity: "velocity" };
const index = { Index: "integer", End: "trigger" };
const width = { Width: [0.01, 1, 0.55, "%"] };
const tune = { Base: [0, 127, 60, "", 1], Transpose: [-48, 48, 0, "st", 1] };

function def(
  name: string,
  description: string,
  inputs: Record<string, string[]>,
  outputs: Record<string, string>,
  params: Record<string, unknown>,
  trace: (ctx: ModuleTraceContext) => void
) {
  return {
    name,
    description,
    inputs,
    outputs,
    params,
    color: "#83dfbf",
    prepare: () => () => {},
    trace,
  };
}

function switchPorts(q: any) {
  if (!Number.isInteger(q?.count) || q.count < 2 || q.count > 8 || !kinds.includes(q.kind)) {
    throw Error("Invalid switch sockets");
  }
  const inputs: Record<string, string[]> = { ...transport };
  const outputs: Record<string, string> = { ...index };
  if (q.reverse) inputs.In = [q.kind];
  else outputs.Out = q.kind;
  for (let i = 1; i <= q.count; i++) {
    if (q.reverse) outputs["Out" + i] = q.kind;
    else inputs["In" + i] = [q.kind];
  }
  return { inputs, outputs };
}

const ports = switchPorts(sequenceDefaults("seqswitch"));
const runSteps = (ctx: ModuleTraceContext) => traceSteps(ctx, times, directions, orders);

export const sequencing = {
  busclock: {
    ...def(
      "Project Clock",
      "Pulse and Phase follow the selected division. Ramp tracks the bar. Position counts divisions from zero.",
      {},
      {
        Pulse: "trigger",
        Phase: "cv",
        Beat: "trigger",
        Bar: "trigger",
        Ramp: "cv",
        Running: "gate",
        Reset: "trigger",
        Position: "integer",
      },
      {},
      (ctx) => traceProjectClock(ctx, times)
    ),
    global: true,
  },
  divider: def(
    "Clock Divider",
    "Eight simultaneous clock ratios. Offset delays a pulse by a fraction of its output cycle. External multiplication estimates the incoming period.",
    clock,
    Object.fromEntries(Array.from({ length: 8 }, (_, i) => ["P" + (i + 1), "trigger"])),
    {},
    (ctx) => traceDivider(ctx, times)
  ),
  stepseq: def(
    "Step Sequencer",
    "Root replaces Base in relative mode. Offset adds semitones. Run enables playback or launches a phrase. Patch Event into Voice Allocator for overlapping tails.",
    { ...transport, ...root },
    { ...note, Accent: "cv", Slide: "gate", A: "cv", B: "cv", ...index, Event: "event" },
    { ...tune, ...width, Glide: [0, 1000, 85, "ms"] },
    runSteps
  ),
  cartesian: def(
    "Cartesian",
    "Two independent clocks move across a grid. Address either axis from zero, or scan with 0–1 CV. A disabled cell is silent. Skip searches along the moving axis.",
    {
      XClock: pulse,
      YClock: pulse,
      XReset: pulse,
      YReset: pulse,
      XAddr: address,
      YAddr: address,
      Run: ["gate"],
      ...root,
    },
    { ...note, A: "cv", X: "integer", Y: "integer", ...index, Event: "event" },
    { ...tune, ...width },
    runSteps
  ),
  cvseq: def(
    "CV Sequencer",
    "Draw a modulation sequence. Set each transition to hold, linear or smooth. Address scans the lane by zero-based index or 0–1 CV.",
    transport,
    { Out: "cv", ...index },
    { Smooth: [0, 1000, 0, "ms"], Gain: [0, 1, 1, "%"] },
    runSteps
  ),
  seqswitch: {
    ...def(
      "Sequential Switch",
      "Route one socket to many or select one of several sources. Choose the wire type before patching. Gates, triggers and integers switch instantly.",
      ports.inputs,
      ports.outputs,
      { Fade: [0, 250, 5, "ms"] },
      runSteps
    ),
    signature: (n: ModuleNode, d: Record<string, unknown>) => ({ ...d, ...switchPorts(n.seq) }),
  },
  arp: def(
    "Arpeggiator",
    "Connect Chord Collector to Notes. The mask sets the rhythm. Chord sends simultaneous notes through Event to Voice Allocator.",
    { Notes: ["notes"], ...clock, Run: ["gate"] },
    { ...note, ...index, Event: "event" },
    { Octaves: [1, 4, 1, "", 1], Repeats: [1, 8, 1, "", 1], ...width, Inherit: [0, 1, 1, "%"] },
    runSteps
  ),
  allocator: {
    ...def(
      "Voice Allocator",
      "Distribute a shared event stream across the rack voice slots. Released slots keep their pitch while envelopes decay. Unison follows voice settings.",
      { In: ["event"] },
      note,
      {},
      (ctx) => traceAllocator(ctx, steals)
    ),
    perVoice: true,
    sharedInputs: ["In"],
  },
  trancegate: {
    ...def(
      "Trance Gate",
      "Tempo-synced 16-step rhythmic gate and stereo chopper. Draw step accents and cycle play, rest, tie, and skip.",
      { In: ["audio", "stereo"], ...clock },
      { Out: "stereo", Mono: "audio", Index: "integer" },
      {
        Attack: [1, 80, 6, "ms", 0, "log"],
        Release: [5, 300, 42, "ms", 0, "log"],
        Width: [0.05, 1, 0.72, "%"],
        Bounce: [0, 1, 0.35, "%"],
        Mix: [0, 1, 1, "%"],
      },
      (ctx) => traceTranceGateSeq(ctx, times, directions)
    ),
    color: "#80e8ff",
  },
};
