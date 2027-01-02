import type { Patch, ModuleNode, Mapping, ModuleDefinition } from "../engine/model";
import { filterParams, filterPlot, filterDescription } from "./tone";
import { rackInstruments } from "./rackInstruments";
import { percussion } from "./percussion";
import { stereoFx } from "./stereoFx";
import { busTypes } from "./summer";
import { effectTerminals } from "./effectTerminals";
import { extensions } from "./extensions";
import { domains, compatible, contract } from "../engine/bindings";
import { signature, resolve, voiceModules } from "../engine/voices";
import { instruments, initial, traceLfo } from "./synthesis";
import { expressionPorts, noteInput } from "../engine/expression";
import { checkRoute, register } from "../engine/bindings";
import { kernelTraces } from "./kernels";
import { portScalar } from "./dspHelpers";
import { terrain } from "./terrain";
import { defaultPosition } from "../engine/values";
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
    trace(ctx: import("../engine/dsp/types").ModuleTraceContext) {
      const { dsp, r } = ctx;
      ctx.setOutput(
        "Out",
        dsp`${ctx.extShared("host.edit")} > 0.5 ? ${portScalar(r.Clip)} : ${portScalar(r.Gen)}`
      );
    },
  };
}
import { bodies } from "./bodies";
import { harmonics } from "./harmonics";
import { patchUtilities } from "./patchUtilities";
import { analogGlueModules } from "./analogGlue";
import { guitarFxModules } from "./guitarFx";
import { modFxModules } from "./modFx";
import { studioFxModules } from "./studioFx";
import { digitalFxModules } from "./digitalFx";
import { comboModules } from "./comboModules";
import { creativeFxModules } from "./creativeFx";
import { spectralFxModules } from "./spectralFx";
import { creativeGenerators } from "./creativeGenerators";
import { dispersiveFold } from "./dispersiveFold";
import { resbankModule } from "./resbank";
import { reedModule } from "./reed";
import { glitchModules } from "./glitchModules";
import { wavetableModule } from "./wavetable";
import { slurpModules } from "./slurp";
import { spectralMorphModule } from "./spectralMorph";
export const MIX_SLOTS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;

const definitions: Record<string, any> = {
  ...bodies,
  ...harmonics,
  ...rackInstruments,
  ...percussion,
  ...patchUtilities,
  ...comboModules,
  ...analogGlueModules,
  ...guitarFxModules,
  ...modFxModules,
  ...studioFxModules,
  ...digitalFxModules,
  ...creativeFxModules,
  ...spectralFxModules,
  ...creativeGenerators,
  ...glitchModules,
  ...slurpModules,
  fold: dispersiveFold,
  resbank: resbankModule,
  reed: reedModule,
  wavetable: wavetableModule,
  specmorph: spectralMorphModule,
  pitchselect: selector("Pitch", "pitch", note, 48),
  gateselect: selector("Gate", "gate", gate, 0),
  cvselect: selector("CV", "cv", ["cv", "velocity"], 1),
  ...stereoFx,
  ...extensions,
  ...busTypes,
  ...effectTerminals,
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
  filter: {
    ...define(
      "Filter",
      1,
      { In: sig, CV: sig, Pitch: note },
      { Out: "audio", High: "audio", Band: "audio", Notch: "audio" },
      { ...filterParams, Amount: u(0.68) },
      filterDescription
    ),
    defaults: { Pitch: 60 },
    render: filterPlot,
  },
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
    Object.fromEntries(MIX_SLOTS.map((k) => [k, sig])),
    { Out: "audio" },
    Object.fromEntries(MIX_SLOTS.map((k) => [k, u(0.5)])),
    "Dynamic mini-mixer for up to 8 audio or control signals with faders and inline peak meters."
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
    { In: ["audio", "stereo", "cv", "pitch", "gate", "trigger", "velocity"] },
    { Thru: "audio" },
    { Zoom: [0.1, 8, 1, "×"] },
    "Monitor any audio, stereo, or CV stream without affecting its level. Auto-sums polyphonic voices on screen while passing Thru cleanly."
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
definitions.lfo.trace = traceLfo;
definitions.lfo.name = "Orbit LFO";
definitions.osc.pitched = true;
definitions.osc.defaults = { Pitch: 48 };
definitions.out.defaults = { Gain: 1 };
definitions.vca.defaults = { CV: 1 };
for (const [key, d] of Object.entries(definitions)) {
  if (!d.trace && kernelTraces[key]) d.trace = kernelTraces[key];
  if (typeof d.trace !== "function") {
    throw new Error(`Module '${key}' is missing a symbolic WASM trace(ctx) definition.`);
  }
}
export const generatorTypes: Record<string, string[]> = noteInput.inputs;
import { bindDisplays } from "../components/visualSpec";
bindDisplays(definitions);
export const types: Readonly<Record<string, ModuleDefinition>> = register(definitions);
export function make(t: string, id = t): ModuleNode {
  const p: Record<string, number> = {};
  for (const [k, d] of Object.entries(types[t].params)) p[k] = defaultPosition(d);
  return {
    t,
    id,
    p,
    scope: "auto",
    ...initial(t),
    curve: Array.from({ length: 33 }, (_, i) => Math.sin((i * Math.PI) / 16)),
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
/** The type of signal a cable brings to an input, or undefined while it is empty. */
export function connectedDomain(g: Pick<Patch, "nodes" | "wires">, input: string) {
  const source = g.wires.find(([, to]: string[]) => to === input)?.[0];
  if (!source) return undefined;
  const n = g.nodes.find((x) => x.id === source.slice(0, source.indexOf(".")));
  return n && signature(n, types[n.t]).outputs[source.slice(source.indexOf(".") + 1)];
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
