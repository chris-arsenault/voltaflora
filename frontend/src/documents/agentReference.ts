// Builds public/agent-reference.md, the enumerative half of the agent documentation.
// Sockets, controls, ranges, defaults, choice names, sequencer settings, music names and
// sample banks are read from the same tables the engine and the text reader use. tests/reference.test.ts
// fails when the checked-in file is stale, and `make reference` rewrites it.
import type { ModuleDefinition, Parameter } from "../engine/model";
import { types } from "../modules/modules";
import { categories } from "../components/catalog";
import { choices, nodeOptions } from "./rackText";
import { canBypass } from "../engine/bypass";
import { domains, reductions } from "../engine/voices";
import { DELAY_MODES } from "../modules/delayLayout";
import { banks } from "../samples/banks";
import { initial, syncNames } from "../modules/synthesis";
import { feels } from "../sequencing/groove";
import { divisions } from "../sequencing/rhythm";
import { grids, scales } from "../sequencing/music";
import { sounds } from "./musicText";
import {
  sequenceDefaults,
  settingChoices,
  wholeLanes,
  lengths,
  ranges,
  times,
} from "../sequencing/sequencing";

// The mixer and kit plumbing exist in every rack. The guide describes them.
const builtIn = ["summer", "kit", "strips", "sendin", "sendout", "instout", "fxin", "fxout"];
// Units a Set line may write after the number.
const typedUnits = ["Hz", "ms", "s", "st", "ct", "oct", "dB"];
// Display units with no name table in code.
const unitNotes: Record<string, string> = {
  switch: "0 off, 1 on",
  pan: "-1 left, 1 right",
  playback: "0 play once, 1 follow Gate, 2 loop while Gate is high",
};
const controlNotes: Record<string, string> = {
  "stochastic.Mode": "0 uniform steps, 1 random walk, 2 chaos",
};

const indexed = (names: string[]) => names.map((name, i) => i + " " + name).join(", ");
const quoted = (names: string[]) => names.map((name) => '"' + name + '"').join(", ");
const waves = quoted(["Sine", "Triangle", "Saw", "Square"]);
const unison: Option = [
  "local",
  '`{"count":1..8,"cents":0..100}`, unison inside the module',
  "off",
];
const analogOscOpt: Option = [
  "analog",
  '`{"on":true|false,"tol":0..1,"drift":0..1,"warmth":0..1}`, analog circuit emulation',
  "off",
];
const analogFilterOpt: Option = [
  "analog",
  '`{"on":true|false,"circuit":"OTA"|"Ladder"|"MS20"|"SEM","tol":0..1,"drift":0..1,"warmth":0..1,"track":0..1}`, 2x ZDF analog filter emulation',
  "off",
];
const code = (value: string) => "`" + value + "`";
const syncLength = "0..11, a sync length: " + indexed(syncNames);

// Configure options are checked by hand-written rules in validation.ts and voices.ts, so
// what each accepts is described here. A default is read from initial() where it has one.
type Option = [name: string, accepts: string, fallback?: string];
const compLaneDesc = (dir: string) =>
  `array of 1..8 \`{"name":"...","inputs":1..8,"kind":"audio"|"cv"|"pitch"|"gate"|"trigger"|"velocity"}\` ${dir}`;
const options: Record<string, Option[]> = {
  osc: [unison, analogOscOpt],
  osc3: [unison, analogOscOpt],
  terrain: [unison, analogOscOpt],
  wavetable: [unison, analogOscOpt],
  vector: [analogOscOpt],
  distortion: [analogOscOpt],
  stutter: [
    ["sync", "true for note lengths (Division), false for milliseconds (Time)", code("true")],
  ],
  glitch: [
    ["sync", "true or false"],
    ["division", syncLength],
  ],
  filter: [analogFilterOpt],
  envfilter: [analogFilterOpt],
  stereofilter: [analogFilterOpt],
  notes: [
    ["text", "Markdown notes string up to 8192 characters"],
    ["wide", "true or false; true spans the full rack row", code("false")],
  ],
  bus: [
    [
      "lanes",
      'array of 1..8 `{"name":"...","inputs":1..8}` independent summing lanes on the horizontal separator',
    ],
  ],
  compin: [["lanes", compLaneDesc("external-to-internal input bus lanes for a 2D component")]],
  compout: [
    ["lanes", compLaneDesc("internal-to-external output bus lanes paired with a compin via comp")],
  ],
  complex: [
    ["carrier", waves, code('"Sine"')],
    ["modWave", waves, code('"Sine"')],
    ["topology", quoted(["Through-zero", "Phase", "Exponential"]), code('"Phase"')],
    ["back", "-3..3", code("0")],
    ["tune", "-24..24 semitones", code("0")],
    ["modTune", "-24..24 semitones", code("0")],
    unison,
    analogOscOpt,
  ],
  additive: [["spectrum", "array of exactly 64 amplitudes 0..1, fundamental first", "1/n"]],
  sampler: [
    ["sample", "0..7 for a built-in hit, or a bank object (see the guide, Sampler)", code("0")],
  ],
  delay: [
    ["sync", "true for note lengths (Division), false for milliseconds (Time)", code("false")],
    [
      "mode",
      quoted(DELAY_MODES) +
        "; Auto gives left and right their own times while a stereo cable feeds In, Linked keeps one time, Split always has two",
      code('"Auto"'),
    ],
  ],
  env: [["contour", "0.5, 1, 2 or 4", code("1")]],
  lfo: [
    ["mode", quoted(["Draw", "Sine", "Triangle", "Pulse", "Bend"])],
    ["sync", "true or false"],
    ["division", syncLength],
    ["phase", "0..1"],
    ["bend", "0..1"],
    ["curve", "array of 33, 129 or 513 values -1..1, the wave that Draw plays", "one sine cycle"],
  ],
  mseg: [
    [
      "points",
      "3 to 64 points, each `[x,y]` or `[x,y,curve]`: x rises from 0 to 1, y 0..1, curve above 0 up to 5",
    ],
    ["sustain", "index of a point: loop < sustain < last point"],
    ["loop", "index of a point, from 0"],
    ["behavior", quoted(["Sustain", "One shot", "Loop"])],
    ["sync", "true or false", code("false")],
    ["division", syncLength, code("2")],
  ],
  macro: [["names", "array of 4 strings, each up to 16 characters"]],
  mycelium: [
    [
      "edges",
      "up to 496 links, each `[a,b]` or `[a,b,weight]`: a and b are different oscillators 0..31, weight -3..3",
      "a ring with 12 chords",
    ],
    ["pickup", "0..31, an oscillator index"],
    ["east", "0..31, an oscillator index", code("10")],
    ["west", "0..31, an oscillator index", code("21")],
    ["evolve", "-1..1", code("0")],
    ["distribute", "true or false", code("false")],
    ["tuning", "object mapping an oscillator index to semitones -24..24", code("{}")],
  ],
  voiceselect: [
    ["domain", quoted(domains) + ", the type of In and Out", code('"pitch"')],
    ["index", "1..32, the lane that method 4 reads", code("1")],
  ],
  voicereduce: [["all", "true or false; true includes released lanes", code("false")]],
  gatereduce: [["index", "1..32, the lane count that method 2 requires", code("1")]],
};

// Registry text is written for the app. The reference stays in ASCII.
function ascii(text: string) {
  const plain = text
    .replace(/(\d)–(?=\d)/g, "$1..")
    .replaceAll("–", "-")
    .replaceAll("—", " - ")
    .replaceAll("−", "-")
    .replaceAll("•", "/")
    .replaceAll("·", "-")
    .replaceAll("×", "x")
    .replaceAll("♯", "#")
    .replaceAll("√N", "sqrt(N)")
    .replaceAll("é", "e")
    .replaceAll("à", "a")
    .replace(/[“”]/g, '"');
  if (!isAscii(plain)) throw Error("Add an ASCII spelling to agentReference.ts for: " + plain);
  return plain;
}
const isAscii = (text: string) => /^[\x20-\x7e]*$/.test(text);
const percent = (x: number) => +(x * 100).toFixed(6) + "%";
const noteName = (midi: number) =>
  "C C# D D# E F F# G G# A A# B".split(" ")[midi % 12] + (Math.floor(midi / 12) - 1);
const table = (head: string[], rows: string[][]) =>
  [head, head.map(() => "---"), ...rows].map((row) => "| " + row.join(" | ") + " |").join("\n");
const json = (value: unknown) => code(JSON.stringify(value));

// A name the keyboard cannot type is written by its index.
function choiceText(names: string[]) {
  const typed = names.map((label, i) => (isAscii(label) ? i + " " + label : "")).filter(Boolean);
  return typed.join(", ") + (typed.length < names.length ? "; other values by index" : "");
}
function rangeText([min, max, , unit]: Parameter) {
  if (unit === "%") return min + ".." + max + " or " + percent(min) + ".." + percent(max);
  return min + ".." + max + (typedUnits.includes(unit) ? " " + unit : "");
}
function valuesText(key: string, [, , , unit, whole]: Parameter) {
  if (controlNotes[key]) return controlNotes[key];
  if (choices[unit]) return choiceText(choices[unit]);
  if (unitNotes[unit]) return unitNotes[unit];
  if (unit && unit !== "%" && unit !== "×" && !typedUnits.includes(unit))
    throw Error("Describe the unit " + unit + " of " + key + " in agentReference.ts");
  return whole ? "whole numbers" : "";
}
function control(module: string, name: string, spec: Parameter) {
  const label: string | undefined = choices[spec[3]]?.[spec[2]];
  return [
    name,
    rangeText(spec),
    spec[2] + (label && isAscii(label) ? " (" + label + ")" : ""),
    valuesText(module + "." + name, spec),
  ];
}

// Settings whose limits validateSequence checks inline.
const settingNotes: Record<string, (module: string) => string> = {
  rate: () => "a rate name",
  yRate: () => "a rate name",
  length: (module) => "1.." + lengths[module],
  count: () => "2..8",
  ratio: () => "8 whole numbers: positive multiplies, negative divides, magnitude 1..32",
  offset: () => "8 fractions of the output cycle, each 0 to below 1",
};
function laneText(key: string, steps: number) {
  const kind = wholeLanes.includes(key) ? " whole numbers, each " : " values, each ";
  return "array of up to " + steps + kind + ranges[key][0] + ".." + ranges[key][1];
}
function accepted(module: string, key: string, base: unknown) {
  const list = settingChoices[key];
  if (settingNotes[key]) return settingNotes[key](module);
  if (list) return list.join(typeof list[0] === "number" ? " or " : ", ");
  if (typeof base === "boolean") return "true or false";
  if (Array.isArray(base) && ranges[key]) return laneText(key, base.length);
  throw Error("Describe the " + module + " setting " + key + " in agentReference.ts");
}
function setting(module: string, key: string, base: unknown) {
  const uniform = Array.isArray(base) && base.every((v) => v === base[0]);
  return [key, accepted(module, key, base), uniform ? "all " + base[0] : json(base)];
}

// Every option a new module starts with needs a description, under a name the reader accepts.
function described(module: string, start: Record<string, unknown>) {
  const list = options[module] ?? [];
  for (const key of Object.keys(start))
    if (key !== "seq" && !list.some(([name]) => name === key))
      throw Error("Describe the " + module + " option " + key + " in agentReference.ts");
  for (const [name] of list)
    if (!nodeOptions.includes(name)) throw Error("The reader has no module option " + name);
  return list;
}
function optionRows(module: string) {
  const start: Record<string, unknown> = initial(module),
    methods = reductions[module]?.[3] ?? [],
    rows: string[][] = [];
  if (start.seq) rows.push(["seq", "settings object, see the table below", ""]);
  if (methods.length > 1) rows.push(["method", indexed(methods), code("0")]);
  for (const [name, accepts, fallback = ""] of described(module, start)) {
    const value = JSON.stringify(start[name]);
    rows.push([name, accepts, value && value.length < 80 ? code(value) : fallback]);
  }
  if (canBypass(module)) rows.push(["bypass", "true or false", code("false")]);
  return rows;
}

function entry(module: string) {
  const d: ModuleDefinition = types[module],
    sockets = (list: [string, string][]) =>
      list.map(([name, kind]) => name + " (" + kind + ")").join(", ") || "none",
    out = ["### " + module + " (" + ascii(d.name) + ")", "", ascii(d.description), ""];
  out.push(
    "- Inputs: " +
      sockets(Object.entries(d.inputs).map(([name, accepts]) => [name, accepts.join("|")]))
  );
  out.push("- Outputs: " + sockets(Object.entries(d.outputs)));
  const resting = Object.entries<number>(d.defaults ?? {}).map(
    ([name, value]) =>
      name + " " + value + (d.inputs[name]?.join() === "pitch" ? " (" + noteName(value) + ")" : "")
  );
  if (resting.length) out.push("- Unpatched: " + resting.join(", "));
  const controls = Object.entries(d.params).map(([name, spec]) => control(module, name, spec));
  if (controls.length) out.push("", table(["Control", "Range", "Default", "Values"], controls));
  else out.push("- Controls: none");
  const rows = optionRows(module);
  if (rows.length) out.push("", table(["Option", "Accepts", "Default"], rows));
  const seq: Record<string, unknown> | undefined = sequenceDefaults(module);
  if (seq)
    out.push(
      "",
      table(
        ["`seq` setting", "Accepts", "Default"],
        Object.entries(seq).map(([key, base]) => setting(module, key, base))
      )
    );
  return out.join("\n");
}

export function reference() {
  const groups = Object.entries(categories).map(([name, list]) => [name, list.split(" ")] as const),
    listed = groups.flatMap(([, list]) => list),
    older = Object.keys(types).filter((key) => !listed.includes(key) && !builtIn.includes(key)),
    rates = Object.keys(times).join(", "),
    recorded = Object.entries(banks).filter(([, bank]) => bank.group !== "Release");
  return `# Voltaflora 1 reference for agents

<!-- Generated from the module registry by frontend/src/documents/agentReference.ts. Run \`make reference\` after changing a module. -->

This file lists every Voltaflora module with its sockets, controls and options, followed by the
rate names, the music names and the sample banks. [agent-guide.md](agent-guide.md) specifies the
commands that use them. Read the guide first, then look up each module and name you use here.

## Reading an entry

A heading gives the module code and, in parentheses, the name the app shows. Write the code in
\`Add\`. Copy codes, sockets, controls and options letter for letter.

- **Inputs** lists each input socket with the signal types it accepts, separated by \`|\`. An
  input takes one wire.
- **Outputs** lists each output socket with its type. An output feeds any number of wires.
- **Unpatched** lists the inputs that rest at a value other than 0 while no wire reaches them.
- The control table lists what \`Set\`, \`Map\` and \`Automate\` address.
  - **Range** is the accepted range. A unit after it may follow the number in \`Set\`, as in
    \`3 ms\`. A range written \`0..1 or 0%..100%\` takes the fraction or the percentage.
  - **Default** is the value a control holds without a \`Set\` line.
  - **Values** names the choices, which \`Set\` takes by index or by name, and marks the controls
    that take whole numbers.
- The option table lists what \`Configure\` sets on that module. Every module also takes \`scope\`,
  \`desc\` (free-text subtitle up to 40 characters) and \`comp\` (parent \`compin\` id for 2D grouping).
- A sequencer has a second table for the settings inside its \`seq\` option.

## Modules by purpose

${table(
  ["Purpose", "Modules"],
  groups.map(([name, list]) => [name, list.join(", ")])
)}

${groups.map(([name, list]) => "## " + name + "\n\n" + list.map(entry).join("\n\n")).join("\n\n")}

## Older exports only

The module browser hides these. They appear in older exports. Keep them when editing one, and
build new patches from the modules above.

${older.map(entry).join("\n\n")}

## Rate names

A sequencer \`rate\` or \`yRate\` takes one of these names. A trailing \`.\` is dotted and a trailing
\`T\` is a triplet.

${rates}

## Music names

\`Swing\` and \`Pad\` lines and the \`scale\` of a \`Phrase\` line take these names as written.

${table(
  ["List", "Names"],
  [
    ["Swing feels", Object.keys(feels).join(", ")],
    ["Drum sounds", sounds.join(", ")],
    ["Drum grids", Object.keys(divisions).join(", ")],
    ["Scales", Object.keys(scales).join(", ")],
  ]
)}

## Sample banks

\`Configure <name>.sample {"bank":"<id>","version":1,"name":"<Name>"}\` loads a recorded
instrument into a sampler.

${table(
  ["Bank id", "Name", "Group", "Velocity layers"],
  recorded.map(([id, bank]) => [id, ascii(bank.name), bank.group, String(bank.layers)])
)}
`;
}

export function agentRegistry(): string {
  const familyBySlug = new Map<string, string>();
  for (const [family, list] of Object.entries(categories)) {
    for (const slug of list.split(" ")) familyBySlug.set(slug, family);
  }
  const modules: Record<string, unknown> = {};
  for (const slug of Object.keys(types).sort()) {
    const def: ModuleDefinition = types[slug];
    const isBuiltin = builtIn.includes(slug);
    const params: Record<string, unknown> = {};
    for (const [paramName, spec] of Object.entries(def.params)) {
      const [min, max, defVal, unit, integer] = spec;
      params[paramName] = {
        min,
        max,
        default: defVal,
        unit: unit || "",
        integer: Boolean(integer),
      };
    }
    modules[slug] = {
      name: ascii(def.name),
      family: isBuiltin ? "Built-in" : (familyBySlug.get(slug) ?? "Modules"),
      builtin: isBuiltin,
      inputs: def.inputs,
      outputs: def.outputs,
      params,
      canBypass: canBypass(slug),
      hasSeq: Boolean(sequenceDefaults(slug)),
    };
  }
  const choiceMap: Record<string, string[]> = {};
  for (const key of Object.keys(choices).sort()) {
    choiceMap[key] = (choices[key] as string[]).map((label) => String(label));
  }
  const sampleBanks: Record<string, { name: string; group: string }> = {};
  for (const id of Object.keys(banks).sort()) {
    const bank = banks[id];
    sampleBanks[id] = { name: ascii(bank.name), group: bank.group };
  }
  return (
    JSON.stringify(
      {
        modules,
        choices: choiceMap,
        typedUnits,
        nodeOptions: [...nodeOptions].sort(),
        rates: Object.keys(times),
        swingFeels: Object.keys(feels),
        drumSounds: sounds,
        drumGrids: Object.keys(divisions),
        phraseSteps: Object.keys(grids),
        scales: Object.keys(scales),
        sampleBanks,
      },
      null,
      2
    ) + "\n"
  );
}
