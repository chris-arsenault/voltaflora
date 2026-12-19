import type { DrumRow, ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, ports, types, validate, order } from "../src/modules/modules";
import { factory, pollen, preset } from "./fixtures/presets";
import { Ensemble } from "../src/engine/ensemble";
import { laneValue } from "../src/sequencing/automation";
import { response, register } from "../src/engine/bindings";
import { Performance } from "../src/engine/expression";
import {
  upgrade,
  seconds,
  count,
  divisions,
  ticks,
  schedule,
  drumSample,
} from "../src/sequencing/rhythm";
import { Rack, report } from "./workletHarness";

test("validate and render patches, expression sources, clock, drums and scratchpad", async () => {
  const g = factory();
  validate(g);
  assert.throws(() => validate({ ...g, wires: [["osc.Out", "env.Gate"]] }));
  assert.throws(() => validate({ ...g, wires: [["chaos.X", "osc.Pitch"]] }));
  assert.throws(() => validate({ ...g, wires: [...g.wires, ["osc.Out", "filter.In"]] }));
  validate({
    ...g,
    wires: [
      ["osc.Out", "filter.CV"],
      ["env.Env", "delay.In"],
    ],
  });
  assert.equal(laneValue(g.lanes[0][0], 0.36), 0.58);
  let engine = new Ensemble(48000);
  engine.running = true;
  function render() {
    const l = new Float32Array(48000),
      r = new Float32Array(48000);
    engine.render(l, r);
    for (const a of [l, r]) {
      assert(a.every((x) => Number.isFinite(x) && Math.abs(x) <= 1));
      assert(a.some((x) => Math.abs(x) > 0.02));
    }
    return l;
  }
  engine.set(g);
  const base = render(),
    pos = engine.pos[0];
  engine.mode = 1;
  const notes = JSON.stringify(g.notes[0]);
  assert.notDeepEqual(render(), base);
  assert.equal(engine.pos[0], pos);
  assert.equal(JSON.stringify(g.notes[0]), notes);
  engine.mode = 0;
  g.lanes[0][0].on = true;
  engine.set(JSON.parse(JSON.stringify(g)));
  render();
  for (const k in types)
    if (k !== "instout" && k !== "summer" && !g.nodes.some((n: ModuleNode) => n.t === k))
      g.nodes.push(make(k));
  g.wires.push(["filter.High", "osc.FM"]);
  assert.equal(order(g).length, g.nodes.length);
  engine.set(g);
  render();
  console.log(
    "Passed socket compatibility, editor isolation, transport position, envelope, automation, bounded feedback and all " +
      g.nodes.length +
      " module render checks."
  );

  const patch = JSON.parse(JSON.stringify(pollen()));
  const bus: Record<string, any> = {};
  const perf = new Performance(patch, bus);
  const value = (name: string) => bus["note." + name].v;
  perf.tick(0, true, 0, 48000);
  assert.equal(value("Trigger"), 1);
  assert.equal(value("Velocity"), 0.45);
  assert.equal(value("Pitch"), 36);
  assert.equal(value("Slur"), 1);
  perf.tick(0, true, 1.99, 48000);
  assert.equal(value("Gate"), 1);
  perf.tick(0, true, 2, 48000);
  assert.equal(value("Accent"), 1);
  assert.equal(value("Velocity"), 0.9);
  assert.equal(value("Gate"), 1);
  assert.equal(value("Pitch"), 43);
  perf.tick(0, true, 3.99, 48000);
  assert.equal(value("Gate"), 0);
  perf.tick(0, true, 4.5, 48000);
  assert.equal(value("Staccato"), 1);
  assert.equal(value("Gate"), 1);
  perf.tick(0, true, 5, 48000);
  assert.equal(value("Gate"), 0);
  perf.tick(1, true, 0, 48000);
  assert.equal(value("Slur"), 0);
  assert.equal(value("Velocity"), patch.notes[1][0][3]);
  assert.equal(response(60, "pitch", { center: 48, span: 24, curve: 1 }), 0.5);
  assert.equal(response(36, "pitch", { center: 48, span: 24, curve: 1 }), -0.5);
  assert.equal(response(0.5, "velocity", { low: 0.25, high: 0.75, curve: 2 }), 0.25);
  assert.throws(() =>
    register({ bad: { inputs: { A: ["bogus"] }, outputs: {}, params: {}, trace() {} } })
  );
  assert.throws(() => validate({ ...patch, generator: { pitch: "eu.Pulse" } }));
  assert.throws(() => validate({ ...patch, wires: [["note.Velocity", "terrain.Pitch"]] }));
  assert.throws(() =>
    validate({
      ...patch,
      mods: [
        { src: "note.Velocity", dest: "filter.Cutoff", depth: 0.5, curve: 1, low: 0.5, high: 0.5 },
      ],
    })
  );
  for (const src of ["Pitch", "Velocity", "Accent", "Slur", "Staccato"]) {
    for (const dest in ports(patch, "params"))
      validate({ ...patch, mods: [{ src: "note." + src, dest, depth: -0.4, curve: 0.5 }] });
  }
  engine = new Ensemble(48000);
  engine.set(patch);
  engine.running = true;
  const a = new Float32Array(128);
  engine.render(a, a);
  const v0 = engine.parts[0].stacks[0];
  assert.equal(v0.effective["terrain.Relief"], patch.nodes[4].p.Relief + 0.48 * 0.45 ** 2);
  assert.equal(v0.states.env.c, 1);
  engine.setKnob("out", "Level", 0.23);
  assert.equal(v0.effective["out.Level"], 0.23);
  const before = v0.effective["terrain.Radius"];
  engine.mode = 1;
  engine.render(a, a);
  assert.ok(v0.effective["terrain.Radius"] < before);
  engine.mode = 0;
  render();
  const clone = new Ensemble(44100);
  clone.set(patch);
  clone.running = true;
  const buffer = new Float32Array(128);
  for (let i = 0; i < 800; i++) {
    clone.render(buffer, buffer);
    assert(buffer.every(Number.isFinite));
  }
  console.log(
    "Passed expression timing, range and polarity mappings, all knob targets, terrain DSP, parameter updates and 44.1/48 kHz render checks."
  );
  const rack = new Rack();
  const send = (data: any) => rack.port.onmessage({ data: structuredClone(data) });
  send({ g: patch });
  send({ mode: 0, run: true });
  send({ knob: ["out", "Level", 0.4] });
  const stereo = [[new Float32Array(128), new Float32Array(128)]];
  for (let j = 0; j < 16; j++) assert(rack.process([], stereo));
  assert.equal(report[1]["note.Slur"], 1);
  assert.equal(report[3]["out.Level"], 0.4);
  const resume = report[0];
  send({ mode: 1, run: true });
  for (let j = 0; j < 16; j++) rack.process([], stereo);
  assert.equal(report[1]["note.Slur"], 0);
  assert.equal(rack.engine.pos[0], resume);
  send({ mode: 0, run: true });
  assert.equal(rack.engine.pos[0], resume);
  const state = rack.engine.parts[0].stacks[0].states;
  const position = rack.engine.index;
  send({ mode: 1, run: true });
  rack.process([], stereo);
  assert.notEqual(rack.scratch.parts[0].stacks[0].states, state);
  send({ mode: 0, run: true });
  assert.equal(rack.engine.index, position);
  assert.equal(rack.engine.parts[0].stacks[0].states, state);
  console.log("Passed worklet messaging, expression observations and scratchpad resume.");

  const rhythm = upgrade({ ...factory(), bpm: 120, drums: [32769, 0, 0] as unknown as DrumRow[] });
  assert.deepEqual(rhythm.drums[0].hits, [0, 90]);
  for (const [meter, steps, duration] of [
    [[4, 4], 16, 2],
    [[3, 4], 12, 1.5],
    [[7, 8], 14, 1.75],
    [[6, 8], 12, 1.5],
    [[5, 16], 5, 0.625],
    [[16, 2], 128, 16],
  ] as [number[], number, number][]) {
    rhythm.meter = meter;
    assert.equal(count(rhythm), steps);
    assert.equal(seconds(rhythm), duration);
    assert.equal(ticks(rhythm), 6 * steps);
    for (const [key, space] of Object.entries<any>(divisions)) {
      const row = rhythm.drums[1];
      row.division = key;
      row.hits = Array.from({ length: Math.ceil(ticks(rhythm) / space) }, (_, i) => space * i);
      assert.equal(schedule(rhythm).filter((x) => x & 2).length, row.hits.length);
    }
  }
  rhythm.meter = [7, 8];
  assert.equal(schedule(rhythm).length, 84);
  assert.equal(schedule(rhythm).filter((x) => x & 1).length, 1);
  rhythm.meter = [4, 4];
  assert.equal(schedule(rhythm)[90] & 1, 1);
  const drums = upgrade({
    ...factory(),
    generator: {},
    nodes: [make("clip")],
    wires: [],
    mods: [],
    lanes: [[], []],
    bpm: 120,
    meter: [7, 8],
    drums: [0, 0, 0] as unknown as DrumRow[],
  });
  drums.drums[0] = { hits: [0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80], sound: 7, division: "1/8T" };
  const seq = new Ensemble(48000);
  seq.set(drums);
  seq.running = true;
  let edges = [],
    prior = 0,
    one = new Float32Array(1);
  for (let i = 0; i < 84005; i++) {
    seq.render(one, one);
    assert.equal(one[0], 0);
    const v = seq.parts[0].stacks[0].signals["clip.Kick"].v;
    if (v && !prior) edges.push(i);
    prior = v;
  }
  assert.equal(edges.length, 12);
  edges.forEach((v, i) => assert.ok(Math.abs(v - Math.min(i * 8000, 84000)) <= 1));
  for (let j = 0; j < 7; j++)
    assert.ok(
      Array.from({ length: 200 }, (_, i) => drumSample(j, i / 48000)).some(
        (x) => Math.abs(x!) > 0.01
      )
    );
  console.log(
    "Passed meter, division, legacy patch, trigger-only, seven drum sounds and sample timing tests."
  );
});

test("v4 allocation, scratch automation isolation, rack switching, network, unison and mutation tests", async () => {
  const { Ensemble, allocate } = await import("../src/engine/ensemble");
  const { randomize } = await import("../src/views/studio");
  const song = preset(),
    cfg = { ...song.settings, voices: 2 };
  const phrase = [
    [0, 60, 8, 0.8],
    [1, 64, 8, 0.3],
    [2, 67, 3, 0.7],
  ];
  assert.equal(allocate(phrase, cfg)[0][0][2], 2);
  assert.equal(allocate(phrase, { ...cfg, steal: "Quietest" })[1][0][2], 1);
  assert.equal(phrase[0][2], 8);
  assert.equal(
    allocate(
      [
        [0, 60, 2, 0.8, { slur: true }],
        [2, 62, 3, 0.5],
      ],
      cfg
    )[0].length,
    2
  );
  song.lanes = [0.2, 0.8].map((x) => [
    {
      dest: "out.Level",
      on: true,
      shape: "Linear",
      points: [
        [0, x],
        [1, x],
      ],
    },
  ]);
  const e = new Ensemble(48000);
  e.set(song);
  e.running = true;
  function block(n: any) {
    const l = new Float32Array(n),
      r = l.slice();
    e.render(l, r);
    assert(l.every(Number.isFinite) && r.every(Number.isFinite));
    assert(l.some((x) => Math.abs(x) > 0.00001));
    return l.some((x, i) => x !== r[i]);
  }
  block(18000);
  const voices = e.parts[0].stacks;
  assert.deepEqual(
    voices.filter((v: any) => v.performance.bus.Gate.v).map((v: any) => v.performance.bus.Pitch.v),
    [36, 43, 51]
  );
  assert.equal(voices[0].effective["out.Level"], 0.2);
  assert(e.parts[0].peak > 0);
  const old = voices[0].networks.mycelium.phases[4];
  e.disturb("mycelium", 4);
  assert.notEqual(voices[0].networks.mycelium.phases[4], old);
  const pos = e.pos[0];
  e.mode = 1;
  block(512);
  assert.equal(e.pos[0], pos);
  assert.equal(voices[0].effective["out.Level"], 0.8);
  Object.assign(song, preset("complex"));
  song.settings.unison = 2;
  song.locks = ["complex.Index"];
  const index = song.nodes[0].p.Index;
  randomize(song, 10, () => 0.9);
  assert.equal(song.nodes[0].p.Index, index);
  e.mode = 0;
  e.set(structuredClone(song));
  assert.equal(e.parts[0].stacks.length, 8);
  assert(block(2048));

  console.log(
    "Passed v4 allocation, scratch automation isolation, rack switching, network, unison and mutation tests."
  );
});

test("fixed oscillator chord with three cutoff values, explicit gate and reset, and legacy routing migration", async () => {
  const { Ensemble } = await import("../src/engine/ensemble");
  const { preset } = await import("./fixtures/presets");
  const { migrateRoutes } = await import("../src/documents/migration");
  const patch = preset("prism");
  const sample = (g: any, mode = 0, length = 128) => {
    const e = new Ensemble(48000);
    e.set(structuredClone(g));
    e.mode = mode;
    e.running = true;
    e.render(new Float32Array(length), new Float32Array(length));
    return e.parts[0].stacks;
  };
  const chord = sample(patch).slice(0, 3);
  assert.equal(chord.filter((v: any) => v.states.complex).length, 1);
  assert.equal(new Set(chord.map((v: any) => v.signals["complex.Raw"])).size, 1);
  assert.equal(new Set(chord.map((v: any) => v.effective["filter.Cutoff"])).size, 3);
  assert.equal(new Set(chord.map((v: any) => v.signals["complex.Raw"].v)).size, 1);
  patch.wires.push(["note.Pitch", "complex.Pitch"]);
  assert.equal(
    new Set(
      sample(patch)
        .slice(0, 3)
        .map((v: any) => v.states.complex.b)
    ).size,
    3
  );
  patch.wires = patch.wires.filter(([src]) => src !== "note.Gate");
  for (const mode of [0, 1]) assert.equal(sample(patch, mode)[0].signals["mseg.Env"].v, 0);
  patch.wires.push(["note.Trigger", "mseg.Gate"]);
  assert(sample(patch, 0, 48)[0].signals["mseg.Env"].v > 0);
  const legacy = factory();
  legacy.clip = true;
  const env = legacy.nodes.find((n: ModuleNode) => n.t === "env")!;
  delete env.p.Gain;
  env.follow = env.velocityGain = true;
  legacy.nodes.find((n: ModuleNode) => n.t === "osc")!.follow = true;
  legacy.nodes.push({ ...make("lfo"), retrigger: true });
  legacy.wires = legacy.wires.filter(([src]: any) => !src.startsWith("note."));
  legacy.wires.push(
    ["eu.Pulse", "env.Gate"],
    ["quant.Pitch", "osc.Pitch"],
    ["eu.Gate", "lfo.Reset"]
  );
  migrateRoutes(legacy);
  validate(legacy);
  const v = sample(legacy)[0];
  assert.equal(v.states.env.c, 0.8);
  assert(legacy.wires.some(([s, t]: any) => s === "note.Trigger" && t === "lfo.Sync"));
  assert(legacy.wires.some(([s, t]: any) => s === "eu.Pulse" && t === "gateselect.Gen"));
  legacy.wires = legacy.wires.filter(([s]: any) => !s.startsWith("note."));
  legacy.mods = [];
  const snapshot = structuredClone(legacy);
  migrateRoutes(legacy);
  assert.deepEqual(legacy, snapshot);
  assert.equal(sample(legacy)[0].signals["env.Env"].v, 0);
  const lfo = preset();
  const phaseAfterNote = () => {
    const e = new Ensemble(48000);
    e.set(lfo);
    e.running = true;
    const state = e.parts[0].stacks[0].states.lfo;
    state.a = 0.6;
    e.render(new Float32Array(1), new Float32Array(1));
    return state.a;
  };
  assert(phaseAfterNote() > 0.6);
  lfo.wires.push(["note.Trigger", "lfo.Reset"]);
  assert(phaseAfterNote() < 0.001);
  console.log(
    "Passed fixed oscillator chord with three cutoff values, explicit gate and reset, and legacy routing migration."
  );
});
