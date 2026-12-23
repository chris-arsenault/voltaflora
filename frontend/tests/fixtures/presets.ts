import type {
  DrumRow,
  Lane,
  Mapping,
  ModuleNode,
  Note,
  Patch,
  Session,
} from "../../src/engine/model";
import { defaults, project } from "../../src/engine/ensemble";
import { addSend, sketch, strips } from "../../src/library/sketch";
import { make } from "../../src/modules/modules";

function presetConfluence(): Session {
  const g = preset("complex");
  g.name = "Confluence";
  g.settings.voices = 3;
  g.nodes = [
    "complex",
    "mseg",
    "filter",
    "vca",
    "voicesum",
    "lfo",
    "voicereduce",
    "fold",
    "delay",
    "out",
  ].map((t) => make(t));
  g.nodes[0].local = { count: 3, cents: 9 };
  g.nodes[5].sync = true;
  g.nodes[5].division = 2;
  g.nodes[6].method = 1;
  g.wires = [
    ["note.Pitch", "complex.Pitch"],
    ["note.Gate", "mseg.Gate"],
    ["complex.Out", "filter.In"],
    ["filter.Out", "vca.In"],
    ["mseg.Env", "vca.CV"],
    ["vca.Out", "voicesum.In"],
    ["note.Velocity", "voicereduce.In"],
    ["voicesum.Out", "fold.In"],
    ["fold.Out", "delay.In"],
    ["delay.Out", "out.In"],
  ];
  g.mods = [
    { src: "lfo.Out", dest: "filter.Cutoff", depth: 0.14, curve: 1 },
    { src: "note.Pitch", dest: "filter.Cutoff", depth: 0.24, curve: 1, center: 43, span: 24 },
    { src: "voicereduce.Out", dest: "fold.Drive", depth: 0.28, curve: 1 },
  ];
  g.send = 0;
  return g;
}

function presetPrism(): Session {
  const g = preset("complex");
  g.name = "Prism";
  g.wires = g.wires.filter(([s]) => s !== "note.Pitch");
  g.mods = g.mods.filter((m: Mapping) => m.src !== "note.Velocity" && m.dest !== "filter.Cutoff");
  g.mods.push({
    src: "note.Pitch",
    dest: "filter.Cutoff",
    center: 43,
    span: 18,
    depth: 0.56,
    curve: 1,
  });
  return g;
}

export function preset(kind = "mycelium"): Session {
  if (kind === "confluence") return presetConfluence();
  if (kind === "prism") return presetPrism();
  const isComplex = kind === "complex";
  const label = isComplex ? "Duplex" : "Mycelium";
  const title = isComplex ? "Glasshouse" : "Root Choir";
  const modDestA = kind + (isComplex ? ".Index" : ".Couple");
  const modDestVel = kind + (isComplex ? ".Fold" : ".Focus");
  const g: Record<string, unknown> = {
    track: "main",
    label,
    name: title,
    bpm: 104,
    volume: 0.64,
    meter: [4, 4],
    drums: [0, 0, 0],
    clip: true,
    generator: {},
    groups: [],
    lanes: [[], []],
    nodes: [kind, "mseg", "filter", "lfo", "macro", "vca", "out"].map((k) => make(k)),
    wires: [
      ["note.Pitch", kind + ".Pitch"],
      ["note.Gate", "mseg.Gate"],
      [kind + ".Out", "filter.In"],
      ["filter.Out", "vca.In"],
      ["mseg.Env", "vca.CV"],
      ["vca.Out", "out.In"],
      ["mseg.Env", "filter.CV"],
    ],
    mods: [
      { src: "lfo.Out", dest: "filter.Cutoff", depth: 0.26, curve: 1, via: "macro.B" },
      { src: "macro.A", dest: modDestA, depth: 0.62, curve: 1 },
      { src: "note.Velocity", dest: modDestVel, depth: 0.48, curve: 1 },
      { src: "macro.C", dest: "filter.Res", depth: 0.23, curve: 1 },
      { src: "macro.D", dest: "mseg.Time", depth: 0.14, curve: 1 },
    ],
    settings: { ...defaults, voices: 4 },
    level: 0.86,
    send: 0.72,
    notes: [
      [
        [0, 36, 7, 0.68],
        [0, 43, 7, 0.53],
        [0, 51, 7, 0.79],
        [8, 34, 4, 0.82],
        [8, 41, 4, 0.6],
        [8, 50, 4, 0.62],
        [12, 39, 3, 0.7],
        [12, 46, 3, 0.62],
        [12, 55, 3, 0.92],
      ],
      [
        [0, 36, 7, 0.8],
        [0, 43, 7, 0.65],
        [8, 48, 3, 0.6],
        [12, 51, 3, 0.83],
      ],
    ],
  };
  const nodes = g.nodes as ModuleNode[];
  nodes[3].sync = true;
  nodes[3].division = 2;
  nodes[4].names = ["Bind", "Sway", "Bite", "Decay"];
  return project(g as unknown as Session);
}

export function factory(): Session {
  const nodes = "eu chaos hold quant osc env fold filter delay out".split(" ").map((t) => make(t));
  return {
    generator: { pitch: "quant.Pitch", gate: "eu.Gate" },
    name: "Acid Bloom",
    bpm: 124,
    volume: 0.65,
    nodes,
    wires: (
      [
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
      ] as const
    ).map((s) => s.split(" ") as [string, string]),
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
    ] as [Lane[], Lane[]],
    notes: [
      [0, 3, 7, 10, 12, 7, 3, 7].map((x, i) => [2 * i, 36 + x, 2, 0.8] as Note),
      [0, 3, 7, 10, 12, 7].map((x, i) => [[0, 3, 6, 8, 11, 14][i], 36 + x, 2, 0.8] as Note),
    ],
    drums: [0, 0, 0] as unknown as DrumRow[],
    clip: false,
    groups: [] as Patch[],
    bars: 1,
    meter: [4, 4],
    track: "main",
    label: "Acid Bloom",
    settings: { ...defaults },
    layers: [] as Session[],
  };
}

export function pollen(): Session {
  const g = factory();
  g.name = "Pollen Drift";
  g.clip = true;
  g.bpm = 108;
  g.nodes[4] = make("terrain");
  g.wires = g.wires.map((pair) => [
    pair[0].replace("osc.", "terrain."),
    pair[1].replace("osc.", "terrain."),
  ]);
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

export function bloom(): Session {
  const g = preset("complex");
  g.name = "Daybreak";
  g.label = "Daybreak";
  g.settings.voices = 3;
  g.nodes = ["complex", "filter", "env", "vca"].map((t) => make(t));
  g.wires = [
    ["note.Pitch", "complex.Pitch"],
    ["note.Gate", "env.Gate"],
    ["complex.Out", "filter.In"],
    ["filter.Out", "vca.In"],
    ["env.Env", "vca.CV"],
  ];
  g.mods = [{ src: "note.Velocity", dest: "filter.Cutoff", depth: 0.4, curve: 1 }];
  g.notes[0] = [
    [0, 48, 2, 0.64],
    [3, 55, 1, 0.8],
    [4, 60, 2, 0.52],
    [6, 63, 1, 0.7],
    [8, 58, 3, 0.77],
    [12, 55, 1, 0.69],
    [14, 51, 1, 0.54],
  ];
  for (const sound of [3, 5, 4]) g.drums.push({ sound, hits: [], division: "1/16" });
  sketch(g);
  g.wires.push(["vca.Out", "strips.Main"]);
  addSend(g, 0.28);
  return g;
}

export function copperBells(): Session {
  const g = bloom();
  g.label = g.name = "Copper Bells";
  g.nodes = g.nodes.filter((n: ModuleNode) => !["complex", "env", "vca"].includes(n.t));
  g.wires = g.wires.filter(
    ([s, t]) =>
      !["complex", "env", "vca", "filter"].some(
        (id) => s.startsWith(id + ".") || t.startsWith(id + ".")
      )
  );
  const shift = make("turing");
  const coin = make("bernoulli");
  const shape = make("slope");
  const bank = make("resonator");
  const filter = g.nodes.find((n: ModuleNode) => n.t === "filter");
  const delay = g.nodes.find((n: ModuleNode) => n.t === "delay" && n.section);
  g.nodes.unshift(shift, coin, shape, bank);
  Object.assign(shift.p, { Change: 0.18, Range: 0.58 });
  Object.assign(coin.p, { Chance: 0.69 });
  Object.assign(shape.p, { Rise: 0.22, Fall: 0.63, Bend: 0.32 });
  Object.assign(bank.p, { Ring: 0.62, Shape: 0.16, Mix: 1, Damp: 0.19 });
  Object.assign(filter!.p, { Mode: 1, Drive: 0.36, Bias: 0.53, Cutoff: 0.58, Res: 0.24 });
  Object.assign(delay!.p, { Type: 0.5, Age: 0.48, Feedback: 0.4512, Cross: 0.81 });
  strips(g).p.MainSendA = 0.76;
  g.wires.push(
    ["note.Trigger", "turing.Clock"],
    ["note.Gate", "bernoulli.In"],
    ["bernoulli.A", "slope.Trig"],
    ["note.Pitch", "resonator.Pitch"],
    ["note.Trigger", "resonator.Strike"],
    ["resonator.Out", "filter.In"],
    ["filter.Out", "strips.Main"]
  );
  g.mods = [
    { src: "turing.CV", dest: "resonator.Shape", depth: 0.19, curve: 1, slew: 28 },
    { src: "bernoulli.B", dest: "resonator.Damp", depth: 0.45, curve: 1, slew: 6 },
    { src: "slope.Out", via: "note.Velocity", dest: "filter.Cutoff", depth: 0.32, curve: 1 },
    { src: "note.Velocity", dest: "filter.Drive", depth: 0.24, curve: 1 },
  ];
  return g;
}
