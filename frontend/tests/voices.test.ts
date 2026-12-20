import type { ModuleNode, Mapping } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, validate } from "../src/modules/modules";
import { factory } from "./fixtures/presets";

test("scope inference, depth, feedback, typed selection, gate and CV reduction, two summation boundaries, independent unison and shared Mycelium", async () => {
  const { resolve } = await import("../src/engine/voices");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { laneCount } = await import("../src/engine/programs");
  const { preset } = await import("./fixtures/presets");
  const graph = preset("confluence");
  const run = (patch: any, frames = 1800, mode = 0) => {
    const engine = new Ensemble(48000);
    engine.set(structuredClone(patch));
    engine.running = true;
    engine.mode = mode;
    const l = new Float32Array(frames),
      r = l.slice();
    engine.render(l, r);
    assert(l.every(Number.isFinite) && r.every(Number.isFinite));
    return { part: engine.parts[0], l, r };
  };
  const { part, l } = run(graph);
  assert(l.some((v) => Math.abs(v) > 0.01));
  assert.equal(laneCount(graph), 3);
  const voices = part.stacks,
    first = voices[0];
  for (const key of ["lfo", "voicereduce", "voicesum", "delay", "fold", "out"])
    assert.equal(voices.filter((v: any) => v.states[key]).length, 1);
  for (const key of ["complex", "filter", "vca", "mseg"])
    assert.equal(voices.filter((v: any) => v.states[key]).length, 3);
  assert(voices.every((v: any) => v.signals["lfo.Out"] === first.signals["lfo.Out"]));
  assert(voices.every((v: any) => v.states.complex.copies.filter(Boolean).length === 2));
  assert.equal(first.signals["voicereduce.Out"].v, 0.79);
  assert.equal(
    first.signals["voicesum.Out"].v,
    voices.reduce((a: any, v: any) => a + v.signals["vca.Out"].v, 0) / Math.sqrt(3)
  );
  const lone = structuredClone(graph);
  lone.nodes[0].local.count = 1;
  assert.notDeepEqual(run(lone).l, l);
  const six = structuredClone(graph);
  six.settings.unison = 2;
  assert.equal(run(six).part.family.size, 6);
  assert.equal(run(six, 512, 1).part.family.size, laneCount(six));
  const test = structuredClone(graph);
  test.nodes.push(make("voiceselect"), make("gatereduce"));
  test.wires.push(["note.Pitch", "voiceselect.In"], ["note.Gate", "gatereduce.In"]);
  const read = (k: any) => run(test, 32).part.stacks[0].signals[k + ".Out"].v;
  assert.equal(read("voiceselect"), 51);
  test.nodes.at(-2)!.method = 1;
  assert.equal(read("voiceselect"), 36);
  test.nodes.at(-2)!.domain = "velocity";
  assert.throws(() => validate(test), /Incompatible/);
  test.wires.at(-2)![0] = "note.Velocity";
  assert.equal(read("voiceselect"), 0.68);
  test.nodes.at(-2)!.method = 4;
  test.nodes.at(-2)!.index = 2;
  assert.equal(read("voiceselect"), 0.53);
  test.nodes.at(-1)!.method = 2;
  test.nodes.at(-1)!.index = 3;
  assert.equal(read("gatereduce"), 1);
  test.notes[0][0][0] = 1;
  assert.equal(read("gatereduce"), 0);
  test.nodes[6].method = 0;
  assert.equal(read("voicereduce"), (0.53 + 0.79) / 2);
  test.nodes[6].all = true;
  assert.equal(read("voicereduce"), (0.53 + 0.79) / 3);
  // A polyphonic depth source reopens the voice domain after the first mix.
  const branch = structuredClone(graph);
  branch.mods.push({
    src: "lfo.Out",
    via: "note.Velocity",
    dest: "fold.Mix",
    curve: 1,
    depth: 0.1,
  });
  assert(resolve(branch).has("delay"));
  branch.nodes.push(make("voicesum", "voicesum_aaaaaaaa"));
  branch.wires = branch.wires.filter((e) => e[1] !== "delay.In");
  branch.wires.push(["fold.Out", "voicesum_aaaaaaaa.In"], ["voicesum_aaaaaaaa.Out", "delay.In"]);
  assert(!resolve(branch).has("delay"));
  const dual = run(branch).part.stacks;
  assert.equal(dual.filter((v: any) => v.states.fold).length, 3);
  assert.equal(dual.filter((v: any) => v.states.delay).length, 1);
  branch.nodes.find((n: ModuleNode) => n.id === "fold")!.scope = "shared";
  assert.throws(() => validate(branch), /needs a shared signal/);
  const cycle = preset("complex");
  cycle.nodes.push(make("mix"), make("delay"));
  cycle.wires.push(["mix.Out", "delay.In"], ["delay.Out", "mix.A"], ["complex.Out", "mix.B"]);
  assert(resolve(cycle).has("delay"));
  const shared = preset("prism");
  shared.nodes[0].scope = "voice";
  assert.equal(run(shared).part.stacks.filter((v: any) => v.states.complex).length, 4);
  shared.nodes[0].scope = "shared";
  assert.equal(run(shared).part.stacks.filter((v: any) => v.states.complex).length, 1);
  const network = preset();
  network.wires = network.wires.filter((e) => e[1] !== "mycelium.Pitch");
  network.mods = network.mods.filter((m: Mapping) => m.dest !== "mycelium.Focus");
  const group = run(network).part.stacks;
  assert.equal(group.filter((v: any) => v.networks.mycelium).length, 1);
  assert.equal(new Set(group.map((v: any) => v.signals["mycelium.Out"])).size, 1);
  console.log(
    "Passed scope inference, depth, feedback, typed selection, gate and CV reduction, two summation boundaries, independent unison and shared Mycelium."
  );
});

test("v7 phrase, MIDI, notation, drum cycles, mixer, typed reductions, generation and scratch isolation", async () => {
  const { generate, drumEvents, identity, duplicate, combineTies, unit } =
    await import("../src/sequencing/music");
  const { midi, readMidi } = await import("../src/sequencing/midi");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { preset } = await import("./fixtures/presets");
  const options = { step: "1/8T", voices: 3, density: 100, seed: 292 };
  const ns = generate(options, 0, 28, 14);
  assert.deepEqual(ns, generate(options, 0, 28, 14));
  assert.equal(ns.length, 63);
  assert.equal(ns[3][0] * unit, 320);
  const song = preset("confluence");
  song.meter = [7, 8];
  song.bars = 2;
  song.notes[0] = identity(ns);
  const serial = (notes: any) => notes.map((n: any) => n.slice(0, 3)).sort();
  assert.deepEqual(serial(readMidi(midi(song).buffer)), serial(ns));
  assert.throws(() => readMidi(new ArrayBuffer(4)));
  const pair = identity([
    [0, 48, 1, 0.5],
    [1, 48, 2, 0.6],
  ]);
  Object.assign(pair[0][4], { tie: true, to: pair[1][4].id });
  const copy = duplicate(pair, 2);
  assert.notEqual(copy[0][4].to, pair[0][4].to);
  assert.equal(combineTies(copy)[0][2], 3);
  const row = {
    hits: [0],
    division: "1/16",
    span: 3,
    steps: { 0: { repeat: 2, vel: 0.3, pitch: 57 } },
    sound: 0,
    target: "main",
  };
  song.drums[0] = row;
  assert.deepEqual(
    drumEvents(row, song).map((x) => x.start),
    [0, 0.5, 3, 3.5, 6, 6.5, 9, 9.5, 12, 12.5]
  );
  const routedEngine = new Ensemble(24000);
  routedEngine.set(song);
  assert.equal(routedEngine.parts[0].pads.length, 1);
  assert.equal(song.notes[0].length, ns.length);
  song.drums[0].muted = true;
  song.notes[0] = [
    [14, 48, 4, 0.8, { pressure: 0, pressureEnd: 1 }],
    [14, 60, 4, 0.5],
  ];
  song.nodes.push(
    ...[
      "excite",
      "mycelium",
      "voicecount",
      "triggermerge",
      "collect",
      "stereo",
      "stereosum",
      "split",
      "busclock",
    ].map((t) => make(t))
  );
  song.wires.push(
    ["vca.Out", "excite.In"],
    ["excite.Out", "mycelium.Voices"],
    ["note.Gate", "voicecount.In"],
    ["note.Trigger", "triggermerge.In"],
    ["note.Pitch", "collect.In"],
    ["vca.Out", "stereo.L"],
    ["stereo.Pair", "stereosum.In"],
    ["stereosum.Out", "split.In"]
  );

  const e = new Ensemble(24000);
  e.set(song);
  e.running = true;
  e.bar = 1;
  const L = new Float32Array(24),
    R = L.slice();
  e.render(L, R);
  const [a, b] = e.parts[0].stacks,
    sig = a.signals;
  assert.equal(sig["triggermerge.Out"].v, 1);
  assert.equal(sig["voicecount.Out"].v, 2);
  assert.equal(sig["collect.Out"].data[1], 60);
  assert.equal(sig["excite.Out"].v, song.settings.voices); // The excitation bank retains silent and releasing lanes.
  assert.equal(sig["excite.Out"], b.signals["excite.Out"]);
  assert.equal(b.states.mycelium, undefined);
  assert.equal(sig["busclock.Ramp"], b.signals["busclock.Ramp"]);
  for (let i = 0; i < 200; i++) e.render(L, R);
  assert(L.every(Number.isFinite) && L.some(Boolean));
  assert.equal(sig["split.R"].v, 0);
  assert(sig["note.Pressure"].v > 0.3 && sig["note.Pressure"].v < 0.5);
  assert.throws(() => validate({ ...song, wires: [["excite.Out", "filter.In"]] }));
  const gen = factory();
  gen.chord = [0, 0];
  gen.generators = [null, { gate: "eu.Gate" }];
  const genEngine = new Ensemble(24000);
  genEngine.set(gen);
  const other = genEngine.parts[0].stacks[1];
  assert.equal(other.performance.gateTap, other.signals["eu.Gate"]);
  console.log(
    "Passed v7 phrase, MIDI, notation, drum cycles, mixer, typed reductions, generation and scratch isolation."
  );
});

test("allocate voices with staccato gates", async () => {
  const { allocate, defaults } = await import("../src/engine/ensemble");
  const notes = [
    [0, 52, 5, 0.9],
    [0, 60, 12, 0.8, { staccato: true, gate: 0.1 }],
    [6, 65, 1, 1],
  ];
  const plan = allocate(notes, { ...defaults, voices: 2 });
  assert.equal(plan[1][1][1], 65);
  assert(Math.abs(plan[1][0][2] * plan[1][0][4].gate - 1.2) < 1e-8);
  assert.equal(notes[1][2], 12);
});
