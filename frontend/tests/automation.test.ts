import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, types, validate } from "../src/modules/modules";

test("musical-time automation, linked and detached copies, ranges, project text, pad and scratch playback", async () => {
  const { bloom } = await import("./fixtures/presets");
  const { resizeSong } = await import("../src/sequencing/patterns");
  const { ensureKit } = await import("../src/library/kit");
  const { describe, readDocument } = await import("../src/documents/recipe");
  const { prepare } = await import("../src/documents/documents");
  const { laneValue, prepareLane, recordPoint, repeatRange, pasteRange, copyRange, checkMotion } =
    await import("../src/sequencing/automation");
  const { ensureLane } = await import("../src/views/automationUi");
  const { Ensemble } = await import("../src/engine/ensemble");
  const a = bloom();
  ensureKit(a);
  const legacy: import("../src/engine/model").Lane = {
    shape: "Linear",
    points: [
      [0, 0],
      [0.5, 1],
      [1, 0],
    ],
    dest: "filter.Cutoff",
    on: true,
  };
  a.lanes[0] = [legacy];
  a.lanes[1] = [
    {
      ...structuredClone(legacy),
      points: [
        [0, 0.33],
        [1, 0.33],
      ],
    },
  ];
  resizeSong(a, 4);
  assert.equal(laneValue(legacy, 8 / 64, 64), 1);
  assert.equal(laneValue(legacy, 24 / 64, 64), 0);
  prepareLane(legacy, 64);
  repeatRange(legacy, 64, 0, 16);
  assert.equal(laneValue(legacy, 24 / 64, 64), 1);
  recordPoint(legacy, 64, 40, 0.8);
  assert.equal(laneValue(legacy, 8 / 64, 64), 0.8);
  assert(pasteRange(legacy, 64, 16, copyRange(legacy, 64, 0, 16)));
  recordPoint(legacy, 64, 24, 0.15);
  assert.equal(laneValue(legacy, 24 / 64, 64), 0.15);
  assert.equal(laneValue(legacy, 40 / 64, 64), 0.8);
  legacy.motion.range = [0.2, 0.8];
  assert(Math.abs(laneValue(legacy, 8 / 64, 64) - 0.68) < 1e-6);
  a.nodes.find((n: ModuleNode) => n.t === "sendout")!.rackSlot = 2;
  const pad = ensureLane(a.kit.pads[0].patch, 0, "sampler.Gain", 64);
  recordPoint(pad, 64, 8, 0.45);
  const bus = ensureLane(a.kit.bus, 0, "strips.MainPan", 64);
  recordPoint(bus, 64, 8, 0.6);
  const b = prepare(bloom(), readDocument(describe(a, "project"))).g;
  assert.equal(b.nodes.find((n: ModuleNode) => n.t === "sendout").rackSlot, 2);
  assert.deepEqual(b.lanes, a.lanes);
  assert.deepEqual(b.kit.pads[0].patch.lanes, a.kit.pads[0].patch.lanes);
  assert(checkMotion(legacy.motion));
  assert(!checkMotion({ ...legacy.motion, range: [0.9, 0.2] }));
  assert(
    !checkMotion({
      span: 32,
      repeat: {
        start: 0,
        size: 0,
        variants: {},
        points: [
          [0, 0],
          [1, 1],
        ],
      },
    })
  );
  const e = new Ensemble(48000);
  e.set(b);
  e.running = true;
  function read(bar: number, mode = 0) {
    e.mode = mode;
    e.bar = bar;
    e.pos[mode] = 0.5;
    e.render(new Float32Array(1), new Float32Array(1));
    return e.parts[0].stacks[0].baselines["filter.Cutoff"];
  }
  assert(Math.abs(read(0) - 0.68) < 1e-5);
  assert(Math.abs(read(1) - 0.29) < 1e-5);
  assert(Math.abs(read(0, 1) - 0.33) < 1e-5);
  repeatRange(legacy, 64, 0, 16);
  assert.equal(laneValue(legacy, 24 / 64, 64), 0.2);
  assert.deepEqual(legacy.motion.repeat.variants[1][1], [0.5, 0.15, 1]);
  console.log(
    "Passed musical-time automation, linked and detached copies, ranges, project text, pad and scratch playback."
  );
});

test("independent duplication at adjacent automation boundaries", async () => {
  const { copyRange, pasteRange, laneValue, repeatRange, recordPoint } =
    await import("../src/sequencing/automation");
  const l = {
    dest: "level",
    on: true,
    shape: "Linear",
    points: [
      [0, 0],
      [0.5, 1],
      [1, 0.3],
    ],
    motion: { span: 32 },
  };
  const src = copyRange(l, 32, 0, 16);
  assert(pasteRange(l, 32, 16, src));
  assert(Math.abs(laneValue(l, 0.25) - 0.5) < 1e-6);
  assert.equal(laneValue(l, 0.75), 0.5);
  repeatRange(l, 32, 0, 16);
  pasteRange(l, 32, 16, src);
  recordPoint(l, 32, 16, 0.6);
  assert.equal(laneValue(l, 0), 0);
  assert.equal(laneValue(l, 0.5), 0.6);
  console.log("Passed independent duplication at adjacent automation boundaries");
});

test("automation repeat range validation", async () => {
  const { checkMotion, repeatRange } = await import("../src/sequencing/automation");
  const short: import("../src/engine/model").Lane = {
    dest: "level",
    on: true,
    points: [
      [0, 0],
      [1, 1],
    ],
    shape: "Linear",
  };
  repeatRange(short, 1, 0.8, 1);
  assert(checkMotion(short.motion));
});

test("sequencer transport, chord allocation, unison, release, external division, independent XY and rack text", async () => {
  const { blankRack, prepare } = await import("../src/documents/documents");
  const { describe, readDocument } = await import("../src/documents/recipe");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { sequencing, validateSequence } = await import("../src/sequencing/sequencing");
  const graph = blankRack();
  for (const key of Object.keys(sequencing)) graph.nodes.push(make(key));
  graph.nodes.push(make("collect"));
  const find = (k: any) => graph.nodes.find((n: ModuleNode) => n.id === k)!;
  graph.settings.unison = 2;
  graph.settings.sleep = true;
  graph.notes[0] = [
    [0, 64, 8, 0.6],
    [0, 60, 8, 0.4],
  ];
  find("arp")!.seq.order = "Chord";
  find("cartesian")!.seq.size = 8;
  find("stepseq")!.seq.length = 3;
  find("stepseq")!.seq.pitch[1] = 7;
  find("seqswitch")!.seq.kind = "stereo";
  graph.wires.push(
    ["note.Pitch", "collect.In"],
    ["collect.Out", "arp.Notes"],
    ["arp.Event", "allocator.In"],
    ["divider.P4", "cvseq.Clock"]
  );
  const doc = readDocument(describe(graph, "patch"));
  const restored = prepare(blankRack(), doc).g;
  assert.deepEqual(
    restored.nodes.find((n: ModuleNode) => n.t === "cartesian").seq,
    find("cartesian")!.seq
  );
  assert.throws(() =>
    validateSequence({ ...find("stepseq"), seq: { ...find("stepseq")!.seq, length: 33 } })
  );
  const e = new Ensemble(8000);
  e.running = true;
  e.set(graph);
  const play = (n: any) => e.render(new Float32Array(n), new Float32Array(n));
  play(1);
  const voices = e.parts[0].stacks,
    sig = voices[0].signals,
    v = (key: string) => sig[key].v;
  assert.equal(v("collect.Out"), 2);
  assert.equal(v("busclock.Reset"), 1);
  assert.deepEqual(
    voices.slice(0, 4).map((h: any) => h.signals["allocator.Pitch"].v),
    [60, 60, 64, 64]
  );
  assert.ok(Math.abs(v("allocator.Velocity") - 0.4) < 0.001);
  assert.equal(v("stepseq.Trigger"), 1);
  play(750);
  assert.equal(v("allocator.Gate"), 0);
  play(250);
  assert.equal(v("stepseq.Pitch"), 67);
  assert.equal(v("cvseq.Index"), 0);
  assert.equal(v("cartesian.X"), 1);
  assert.equal(v("cartesian.Y"), 0);
  play(3000);
  assert.equal(v("cartesian.Y"), 1);
  assert.equal(v("cvseq.Index"), 2);
  play(12001);
  assert.equal(v("stepseq.Index"), 1);
  console.log(
    "Passed sequencer transport, chord allocation, unison, release, external division, independent XY and rack text."
  );
});

test("stereo and reverse switching, CV interpolation and scan, Cartesian addressing, one-shot, tie, skip, ratchets, ratios and loop reset", async () => {
  const { signature } = await import("../src/engine/voices");
  const { traceModule } = await import("./traceModule");
  // Small deterministic transport fixture for socket behavior.
  function testCell(t: string, options: Record<string, any> = {}, ports: Record<string, any> = {}) {
    const n = make(t);
    Object.assign(n.seq, options);
    const d = signature(n, types[t]);
    const inputs: Record<string, string | true> = {};
    for (const k of Object.keys(d.inputs)) {
      if (k in ports) inputs[k] = ports[k];
      else if (k.startsWith("In")) inputs[k] = true;
    }
    const c: Record<string, any> = {
      running: true,
      epoch: 0,
      loop: 0,
      unit: 100,
      bar: 16,
      beat: 4,
      turn: 0,
    };
    const m = traceModule(t, { node: n, sr: 800, inputs });
    return {
      m,
      c,
      at(t: number) {
        c.time = c.straight = t;
        c.phase = t / 16;
        m.setTransport(c);
        m.step();
      },
    };
  }
  const sw = testCell("seqswitch", { kind: "stereo", count: 2 }, { Address: "cv" });
  sw.m.setParam("Fade", 0);
  sw.m.setStereo("In1", 0.3, -0.1);
  sw.m.setStereo("In2", -0.4, 0.6);
  sw.at(0);
  assert.equal(sw.m.outL("Out"), 0.3);
  sw.m.setInput("Address", 1);
  sw.at(0.25);
  assert.equal(sw.m.outR("Out"), 0.6);
  sw.m.destroy();
  const rev = testCell(
    "seqswitch",
    { kind: "gate", reverse: true, count: 3 },
    { Address: "integer" }
  );
  rev.m.setInput("In", 1);
  rev.m.setInput("Address", 5);
  rev.at(0);
  assert.equal(rev.m.out("Out3"), 1);
  assert.equal(rev.m.out("Out1"), 0);
  rev.m.destroy();
  const scan = testCell("cvseq", { length: 64 }, { Address: "cv" });
  scan.at(0);
  scan.m.setInput("Address", 1);
  scan.at(0.02);
  assert.equal(scan.m.out("Index"), 63);
  scan.m.destroy();
  const cv = testCell("cvseq", { length: 2, cv: [-1, 1], curve: [0, 1] });
  cv.at(0);
  assert.equal(cv.m.out("Out"), -1);
  cv.at(1);
  cv.at(1.5);
  assert.equal(cv.m.out("Out"), 0);
  cv.m.destroy();
  const grid = testCell("cartesian", { size: 8 }, { XAddr: "cv", YAddr: "integer" });
  grid.m.setInput("XAddr", 1);
  grid.m.setInput("YAddr", 6);
  grid.at(0);
  assert.equal(grid.m.out("Index"), 55);
  grid.m.destroy();
  const one = testCell("stepseq", { mode: "One-shot", length: 2 }, { Run: "gate" });
  one.at(0);
  assert.equal(one.m.out("Gate"), 0);
  one.m.setInput("Run", 1);
  one.at(0.4);
  assert.equal(one.m.out("Trigger"), 1);
  one.m.setInput("Run", 0);
  one.at(1.4);
  assert.equal(one.m.out("Index"), 1);
  one.at(2.4);
  assert.equal(one.m.out("Gate"), 0);
  one.m.setInput("Run", 1);
  one.at(2.5);
  assert.equal(one.m.out("Trigger"), 1);
  one.m.destroy();
  const phrase = testCell("stepseq", {
    length: 5,
    gate: [1, 2, 3, 1, 0],
    ratchet: [1, 1, 1, 2, 1],
  });
  phrase.at(0);
  phrase.at(0.9);
  assert.equal(phrase.m.out("Gate"), 1);
  phrase.at(1);
  assert.equal(phrase.m.out("Trigger"), 0);
  phrase.at(2);
  assert.equal(phrase.m.out("Index"), 3);
  phrase.at(2.5);
  assert.equal(phrase.m.out("Trigger"), 1);
  phrase.at(3);
  assert.equal(phrase.m.out("Gate"), 0);
  phrase.m.destroy();
  const subdiv = testCell("divider");
  for (let i = 0; i <= 32; i++) {
    subdiv.at(i * 0.25);
    assert.equal(subdiv.m.out("P1"), 1);
    assert.equal(subdiv.m.out("P5"), +(i % 12 === 0));
  }
  subdiv.m.destroy();
  const looping = testCell("stepseq", { length: 3, loop: true });
  looping.at(0);
  looping.at(1);
  looping.c.loop++;
  looping.c.turn++;
  looping.at(16);
  assert.equal(looping.m.out("Index"), 0);
  looping.m.destroy();
  console.log(
    "Passed stereo and reverse switching, CV interpolation and scan, Cartesian addressing, one-shot, tie, skip, ratchets, ratios and loop reset."
  );
});

test("generated audio through the mixer, overlapping envelope tails, shared input enforcement and compact lane imports", async () => {
  const { blankRack, prepare } = await import("../src/documents/documents");
  const { readDocument } = await import("../src/documents/recipe");
  const { Ensemble } = await import("../src/engine/ensemble");
  const g = blankRack();
  g.settings.sleep = true;
  g.settings.voices = 2;
  for (const key of ["stepseq", "allocator", "osc", "env", "vca"]) g.nodes.push(make(key));
  g.wires.push(
    ["stepseq.Event", "allocator.In"],
    ["allocator.Pitch", "osc.Pitch"],
    ["allocator.Gate", "env.Gate"],
    ["osc.Out", "vca.In"],
    ["env.Env", "vca.CV"],
    ["vca.Out", "strips.Main"]
  );
  const e = new Ensemble(16000);
  e.set(g);
  e.running = true;
  const audio = new Float32Array(2100);
  e.render(audio, audio.slice());
  assert.ok(audio.some((x) => Math.abs(x!) > 0.01) && audio.every(Number.isFinite));
  const [a, b] = e.parts[0].stacks;
  assert.equal(a.states.env.stage, "Release");
  assert.ok(b.signals["env.Env"].v > 0);
  assert.equal(b.states.stepseq, undefined);
  assert.equal(a.signals["stepseq.Event"], b.signals["stepseq.Event"]);
  assert.throws(
    () => validate({ ...g, wires: [...g.wires, ["note.Pitch", "stepseq.Root"]] }),
    /shared signal/
  );
  const text =
    'Voltaflora patch 1 "Test"\nAdd stepseq\nConfigure stepseq.seq {"length":3,"pitch":[0,4,7]}';
  const seq = prepare(blankRack(), readDocument(text)).g.nodes.find(
    (n: ModuleNode) => n.t === "stepseq"
  ).seq;
  assert.equal(seq.pitch[2], 7);
  assert.equal(seq.pitch.length, 32);
  assert.throws(() => readDocument(text.replace("0,4,7", "0,4,700")));
  console.log(
    "Passed generated audio through the mixer, overlapping envelope tails, shared input enforcement and compact lane imports."
  );
});
