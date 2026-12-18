import type { Patch, ModuleNode, Mapping, KernelContext, ModuleDefinition } from "../engine/model";
import { filterParams, filterPlot, filterDescription, delayParams } from "./tone";
import { rackInstruments } from "./rackInstruments";
import { percussion } from "./percussion";
import { stereoFx } from "./stereoFx";
import { busTypes } from "./summer";
import { extensions } from "./extensions";
import { domains, compatible, contract } from "../engine/bindings";
import { signature, resolve, voiceModules, dependencies } from "../engine/voices";
import { instruments, initial, lfo } from "./synthesis";
import { expressionPorts, noteInput } from "../engine/expression";
import { checkRoute, register } from "../engine/bindings";
import { kernels } from "./kernels";
import { terrain } from "./terrain";
import { norm } from "../engine/values";
export * from "../engine/values";
// Input signatures are sets of accepted wire types. Units and transfer functions
// belong to parameters. All continuous signals run at the sample rate.
export const continuous = ["audio", "cv", "pitch", "gate", "trigger", "velocity"];
const sig = continuous,
  gate = ["trigger", "gate"],
  note = ["pitch"],
  u = (v = 0.5) => [0, 1, v, "%"];

export const colors = ["#8ce4b4", "#c3a1ff", "#ffae78", "#ffda78", "#83d7ed", "#fc96b6"];
const define = (
  name: string,
  color: number,
  inputs: any,
  outputs: any,
  params: any,
  description: string
) => ({ name, color: colors[color], inputs, outputs, params, description });
// Explicit selector for patches with different clip and generated signal paths.
function selector(key: string, domain: string, accepted: any, fallback: any) {
  return {
    ...define(
      key + " Select",
      3,
      { Clip: accepted, Gen: accepted },
      { Out: domain },
      {},
      "Pass Clip during sequence or scratch playback, Gen during generative playback."
    ),
    defaults: { Clip: fallback, Gen: fallback },
    prepare:
      ({ host, r, o }: KernelContext) =>
      () => {
        o.Out.v = host.edit ? r.Clip.v : r.Gen.v;
      },
  };
}
import { bodies } from "./bodies";
import { harmonics } from "./harmonics";
const definitions: Record<string, any> = {
  ...bodies,
  ...harmonics,
  ...rackInstruments,
  ...percussion,
  pitchselect: selector("Pitch", "pitch", note, 48),
  gateselect: selector("Gate", "gate", gate, 0),
  cvselect: selector("CV", "cv", ["cv", "velocity"], 1),
  ...stereoFx,
  ...extensions,
  ...busTypes,
  ...voiceModules,
  ...instruments,
  terrain,
  eu: define(
    "Euclidean",
    0,
    {},
    { Pulse: "trigger", Gate: "gate" },
    { Steps: [1, 16, 16, "", 1], Hits: [1, 16, 9, "", 1], Shift: [0, 15, 0, "", 1] },
    "Distribute pulses across a bar. Clocked in sync with transport."
  ),
  chaos: define(
    "Chaos",
    1,
    {},
    { X: "cv", Y: "cv" },
    { Rate: [0.1, 12, 2.8, "Hz"], Orbit: [23, 48, 29, "", 0] },
    "Lorenz attractor with two correlated control outputs."
  ),
  hold: define(
    "Sample & Hold",
    2,
    { Signal: sig, Trig: gate },
    { Out: "cv" },
    { Scale: u(0.65), Glide: [0, 500, 12, "ms"] },
    "Capture an input on rising edges. Glide between values."
  ),
  quant: define(
    "Quantizer",
    3,
    { CV: sig },
    { Pitch: "pitch" },
    { Root: [0, 11, 0, "root", 1], Octave: [1, 6, 2, "", 1], Scale: [0, 3, 1, "scale", 1] },
    "Snap bipolar input to a scale. Outputs MIDI note numbers."
  ),
  osc: define(
    "Oscillator",
    0,
    { Pitch: note, FM: sig },
    { Out: "audio" },
    { Wave: [0, 3, 1, "wave", 1], Tune: [-24, 24, 0, "st", 1], Fine: [-100, 100, 3, "ct"] },
    "Audio oscillator. Unpatched Pitch defaults to C3. FM spans one octave."
  ),
  env: define(
    "Envelope",
    4,
    { Gate: gate },
    { Env: "cv" },
    {
      Attack: [1, 400, 4, "ms"],
      Decay: [10, 1000, 175, "ms"],
      Sustain: u(0.34),
      Release: [5, 1000, 100, "ms"],
      Gain: u(1),
    },
    "Gate-controlled ADSR. Gain is sampled at the rising edge. To control level with velocity, set Gain to zero and map Velocity at full depth."
  ),
  fold: define(
    "Wavefolder",
    2,
    { In: sig },
    { Out: "audio" },
    { Drive: [1, 12, 2.1, "×"], Mix: u(0.39) },
    "Fold the signal back on itself to introduce harmonics."
  ),
  filter: {
    ...define(
      "Filter",
      1,
      { In: sig, CV: sig },
      { Out: "audio", High: "audio", Band: "audio", Notch: "audio" },
      { ...filterParams, Amount: u(0.68) },
      filterDescription
    ),
    render: filterPlot,
  },
  delay: define(
    "Delay",
    4,
    { In: sig },
    { Out: "audio" },
    { Time: [10, 900, 345, "ms"], Feedback: u(0.39), Mix: u(0.24), ...delayParams },
    "Free-time delay with clean, tape and bucket-brigade heads. Age controls wobble and bandwidth loss on colored heads."
  ),
  out: define(
    "Stereo tap",
    0,
    { In: sig, Gain: sig },
    { Pair: "stereo" },
    { Level: u(0.67), Pan: [-1, 1, 0, "pan"] },
    "Pan and scale a signal before sending it to a stereo input."
  ),
  vca: define(
    "VCA",
    5,
    { In: sig, CV: sig },
    { Out: "audio" },
    { Level: u(1) },
    "Multiply a signal by a control signal."
  ),
  mix: define(
    "Signal mix",
    3,
    { A: sig, B: sig, C: sig },
    { Out: "audio" },
    { A: u(0.5), B: u(0.5), C: u(0.5) },
    "Combine three audio or control signals."
  ),
  lfo: define(
    "Draw LFO",
    1,
    { Reset: gate, Sync: gate },
    { Out: "cv" },
    { Rate: [0.02, 20, 1, "Hz", 0, "log"], Depth: u(1) },
    "Draw a repeating waveform. A rising edge on Reset or Sync restarts the cycle."
  ),
  noise: define("Noise", 4, {}, { Out: "audio" }, { Level: u(0.5) }, "White noise generator."),
  cmp: define(
    "Comparator",
    2,
    { In: sig },
    { Gate: "gate" },
    { Threshold: [-1, 1, 0, ""] },
    "Generate a gate when the signal exceeds the threshold."
  ),
  clip: define(
    "Clip",
    5,
    {},
    {
      Pitch: "pitch",
      Gate: "gate",
      Velocity: "velocity",
      Kick: "trigger",
      Snare: "trigger",
      Hat: "trigger",
    },
    { Transpose: [-24, 24, 0, "st", 1] },
    "Notes and drum triggers from the active editor."
  ),
  scope: define(
    "Oscilloscope",
    4,
    { In: sig },
    { Thru: "audio" },
    { Zoom: [0.1, 8, 1, "×"] },
    "Monitor a live stream without affecting its level. Zoom is display-only."
  ),
  map: define(
    "Scale & Bias",
    3,
    { In: sig },
    { Out: "cv" },
    { Scale: [-4, 4, 1, "×"], Bias: [-2, 2, 0, ""] },
    "Scale and offset any continuous stream."
  ),
};
for (const [key, d] of Object.entries(definitions)) if (!d.prepare) d.prepare = kernels[key];
definitions.lfo.prepare = lfo;
definitions.lfo.name = "Orbit LFO";
definitions.osc.pitched = true;
definitions.osc.defaults = { Pitch: 48 };
definitions.out.defaults = { Gain: 1 };
definitions.vca.defaults = { CV: 1 };
export const generatorTypes: Record<string, string[]> = noteInput.inputs;
import { bindDisplays } from "../components/visualSpec";
bindDisplays(definitions);
export const types: Readonly<Record<string, ModuleDefinition>> = register(definitions);
export function make(t: string, id = t): ModuleNode {
  const p: Record<string, number> = {};
  for (const [k, d] of Object.entries(types[t].params)) p[k] = norm(d, d[2]);
  return {
    t,
    id,
    p,
    scope: "auto",
    ...initial(t),
    curve: Array.from({ length: 33 }, (_, i) => Math.sin((i * Math.PI) / 16)),
  };
}
export function factory(): any {
  const nodes = "eu chaos hold quant osc env fold filter delay out".split(" ").map((t) => make(t));
  return {
    generator: { pitch: "quant.Pitch", gate: "eu.Gate" },
    name: "Acid Bloom",
    bpm: 124,
    volume: 0.65,
    nodes,
    wires: [
      "note.Gate env.Gate",
      "eu.Pulse hold.Trig",
      "chaos.X hold.Signal",
      "hold.Out quant.CV",
      "note.Pitch osc.Pitch",
      "osc.Out fold.In",
      "env.Env filter.CV",
      "fold.Out filter.In",
      "filter.Out delay.In",
      "delay.Out out.In",
      "env.Env out.Gain",
    ].map((s) => s.split(" ")),
    mods: [{ src: "chaos.Y", dest: "fold.Drive", depth: 0.12, curve: 1 }],
    lanes: [
      [
        {
          dest: "filter.Cutoff",
          points: [
            [0, 0.33],
            [0.36, 0.58],
            [0.7, 0.4],
            [1, 0.33],
          ],
          shape: "Smooth",
          on: false,
        },
      ],
      [],
    ],
    notes: [
      [0, 3, 7, 10, 12, 7, 3, 7].map((x, i) => [2 * i, 36 + x, 2, 0.8]),
      [0, 3, 7, 10, 12, 7].map((x, i) => [[0, 3, 6, 8, 11, 14][i], 36 + x, 2, 0.8]),
    ],
    drums: [0, 0, 0],
    clip: false,
    groups: [],
  };
}
import { lanePorts, allLanes } from "../engine/laneSignals";
function external(g: Patch) {
  const instCount = 1 + (Array.isArray(g.layers) ? g.layers.length : (g.layers?.length ?? 0));
  const ports = lanePorts(g.drums?.length ?? 0, instCount);
  for (const k of [
    ...g.wires.map((w) => w[0]),
    ...g.mods.flatMap((m: Mapping) => [m.src, m.via]),
    ...[g.generator, ...(g.generators || [])].flatMap((v) => Object.values(v || {})),
  ])
    if (Object.hasOwn(allLanes, k)) ports[k] = allLanes[k];
  return ports;
}
export function ports(g: Patch, side: string): Record<string, any> {
  return {
    ...(side === "outputs" ? { ...expressionPorts, ...external(g) } : {}),
    ...Object.fromEntries(
      g.nodes.flatMap((n: ModuleNode) =>
        Object.entries(signature(n, types[n.t])[side]).map(([k, v]) => [n.id + "." + k, v])
      )
    ),
  };
}
export function validate(g: Patch) {
  const outs = ports(g, "outputs"),
    ins = ports(g, "inputs"),
    params = ports(g, "params"),
    seen = new Set();
  for (const gen of [g.generator, ...(g.generators || [])])
    for (const [key, source] of Object.entries(gen || {})) {
      if (
        !Object.hasOwn(generatorTypes, key) ||
        typeof source !== "string" ||
        source.startsWith("note.") ||
        !generatorTypes[key].includes(outs[source])
      )
        throw Error("Invalid generator " + key);
    }
  for (const [a, b] of g.wires) {
    const from = g.nodes.find((n: ModuleNode) => n.id === a.split(".")[0]),
      to = g.nodes.find((n: ModuleNode) => n.id === b.split(".")[0]);
    const required = (to && types[to.t])?.requires?.[b.split(".")[1]];
    if (
      !ins[b] ||
      !outs[a] ||
      !compatible(
        contract(outs[a], null, undefined, (from && types[from.t])?.formats?.[a.split(".")[1]]),
        ins[b],
        required
      )
    )
      throw Error(
        "Incompatible sockets. " + (outs[a] || "?") + " → " + (ins[b]?.join(" / ") || "?")
      );
    if (seen.has(b)) throw Error("One cable per input. Use a mixer to combine signals.");
    seen.add(b);
  }
  for (const m of g.mods) {
    if (!Object.hasOwn(outs, m.src) || !Object.hasOwn(params, m.dest))
      throw Error("Missing modulation binding");
    if (m.via && !Object.hasOwn(outs, m.via)) throw Error("Missing depth source");
    if (domains[outs[m.src]].structured || domains[outs[m.via]]?.structured)
      throw Error("Use a decoder before mapping structured data.");
    checkRoute(m);
  }
  resolve(g);
  for (const l of g.lanes.flat()) if (!params[l.dest]) throw Error("Missing automation target");
}
import { layout } from "../engine/graph";
export const order = (g: any) => layout(g).nodes;

export function pollen() {
  const g = factory();
  g.name = "Pollen Drift";
  g.clip = true;
  g.bpm = 108;
  g.nodes[4] = make("terrain");
  g.wires = g.wires.map((pair: any) => pair.map((k: string) => k.replace("osc.", "terrain.")));
  g.notes[0] = [
    [0, 36, 2, 0.45, { slur: true }],
    [2, 43, 2, 0.9, { accent: true }],
    [4, 48, 2, 0.63, { staccato: true }],
    [6, 39, 2, 0.37, { staccato: true }],
    [8, 46, 2, 0.97, { accent: true, slur: true }],
    [10, 43, 2, 0.53, { slur: true }],
    [12, 41, 2, 0.4],
    [14, 39, 2, 0.79, { staccato: true }],
  ];
  g.mods = [
    { src: "note.Pitch", dest: "terrain.Tilt", center: 42, span: 12, depth: 0.36, curve: 1 },
    { src: "note.Velocity", dest: "terrain.Relief", depth: 0.48, curve: 2 },
    { src: "note.Accent", dest: "filter.Cutoff", depth: 0.22, curve: 1 },
    { src: "note.Slur", dest: "terrain.Radius", depth: 0.29, curve: 1 },
    { src: "note.Staccato", dest: "delay.Mix", depth: 0.32, curve: 1 },
    { src: "chaos.Y", dest: "fold.Drive", depth: 0.12, curve: 1 },
  ];
  return g;
}
