import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, types, validate } from "../src/modules/modules";
import { factory } from "./fixtures/presets";

test("v8 incremental edits, continuous drums, generator + pad, feedback, modulation, frame formats and note identity", async () => {
  const { Ensemble } = await import("../src/engine/ensemble");
  const { preset } = await import("./fixtures/presets");
  const { Publisher, apply } = await import("../src/audio/updates");
  const { layout } = await import("../src/engine/graph");
  const { contract, compatible } = await import("../src/engine/bindings");
  const block = (e: any, n = 128) => {
    const l = new Float32Array(n),
      r = l.slice();
    e.render(l, r);
    assert(l.every(Number.isFinite) && r.every(Number.isFinite));
    return l;
  };
  const init = (g: any) => {
    const e = new Ensemble(48000);
    e.set(structuredClone(g));
    e.running = true;
    return e;
  };
  const drum = preset("confluence");
  drum.nodes = [];
  drum.wires = [];
  drum.mods = [];
  drum.drums[0].hits = [0];
  const x = init(drum),
    y = init(drum);
  block(x, 1000);
  block(y, 1000);
  const playing = x.kit[0],
    plan = x.parts[0].program;
  x.set(structuredClone(drum));
  assert.equal(playing, x.kit[0]);
  assert.equal(plan, x.parts[0].program);
  const after = block(x);
  assert(after.some(Boolean));
  assert.deepEqual(after, block(y));
  const g = preset("confluence");
  const pub = new Publisher(),
    messages: any[] = [];
  let e: any;
  const work = {
    context: { sampleRate: 48000 },
    port: {
      postMessage(msg: any) {
        messages.push(msg);
        const m = structuredClone(msg);
        if (m.g) e = init(m.g);
        else if (m.changes) apply(e, m.changes);
        else e.setKnob(...m.knob);
      },
    },
  };
  const send = () => pub.send(work, g);
  send();
  block(e);
  let p = e.parts[0],
    h = p.stacks[0];
  g.nodes.reverse();
  g.label = "Another label";
  send();
  assert.equal(messages.length, 1);
  g.mods[0].depth = 0.55;
  send();
  assert.equal(messages.at(-1).changes[0][1], "depth");
  const lfo = g.nodes.find((n: ModuleNode) => n.t === "lfo");
  lfo!.curve[0] = 0.13;
  send();
  assert.equal(h.g.nodes.find((n: ModuleNode) => n.id === "lfo").curve[0], 0.13);
  assert.equal(p.bound.mods[0].depth, 0.55);
  const serial = p.events.pool[0].serial;
  g.notes[0].push([9, 71, 2, 0.3]);
  send();
  block(e);
  assert.equal(p.events.pool[0].serial, serial);
  g.nodes.find((n: ModuleNode) => n.t === "out")!.p.Level = 0.25;
  send();
  assert.equal(h.effective["out.Level"], 0.25);
  assert.equal(e.parts[0], p);
  g.lanes[0] = [
    {
      dest: "out.Level",
      on: true,
      shape: "Linear",
      points: [
        [0, 0.5],
        [1, 0.5],
      ],
    },
  ];
  send();
  block(e);
  p = e.parts[0];
  g.lanes[0][0].points[0][1] = 0.1;
  send();
  block(e);
  assert.equal(p, e.parts[0]);
  assert(p.stacks[0].effective["out.Level"] < 0.11);
  const f = factory();
  f.settings = { ...g.settings, voices: 3 };
  f.nodes.push(make("event"));
  f.wires.push(["eu.Gate", "event.On"], ["quant.Pitch", "event.Pitch"]);
  f.generator.event = "event.Event";
  f.drums = [
    { division: "1/16", hits: [0], sound: 0, pitch: 71, target: "main" },
    0,
    0,
  ] as unknown as typeof f.drums;
  const gen = init(f);
  block(gen, 32);
  const part = gen.parts[0],
    held = part.events.pool.filter((v: any) => v.state === "held");
  assert.equal(part.track.clip, false);
  assert(held.some((v: any) => v.source === "pad" && v.pitch === 71));
  assert(held.some((v: any) => v.source === "generator"));
  assert.equal(part.track.notes[0].length, f.notes[0].length);
  const fb = preset("complex");
  fb.nodes = ["mix", "fold", "out"].map((t) => make(t));
  fb.mods = [];
  fb.wires = [
    ["note.Gate", "mix.A"],
    ["fold.Out", "mix.B"],
    ["mix.Out", "fold.In"],
    ["fold.Out", "out.In"],
  ];
  const original = block(init(fb));
  fb.nodes.reverse();
  fb.wires.reverse();
  assert.deepEqual(block(init(fb)), original);
  assert.equal(layout(fb).delayed.length, 1);
  fb.nodes.push(make("unitdelay"));
  fb.wires = fb.wires.filter((w) => w[1] !== "mix.B");
  fb.wires.push(["fold.Out", "unitdelay.In"], ["unitdelay.Out", "mix.B"]);
  assert.deepEqual(layout(fb).delayed, [["fold.Out", "unitdelay.In"]]);
  assert(block(init(fb)).some(Boolean));
  assert.equal(contract("spectrum", "shared", 48000).binHz, 48000 / 16384);
  assert(
    !compatible(
      contract("buffer", "shared", 48000, { size: 512 }),
      ["buffer"],
      types.spectrum.requires.Frame
    )
  );
  const notes = preset("confluence");
  notes.notes[0] = [
    [0, 61, 0.05, 0.9, { id: "a" }],
    [0, 61, 0.3, 0.5, { id: "b" }],
    [0.1, 62, 0.1, 0.6, { id: "c" }],
  ];
  notes.settings.voices = 2;
  const active = init(notes);
  block(active, 512);
  assert.deepEqual(
    active.parts[0].events.pool.map((v: any) => v.state),
    ["release", "held"]
  );
  block(active, 256);
  assert.deepEqual(
    active.parts[0].events.pool.map((v: any) => v.id),
    ["c", "b"]
  );
  console.log(
    "Passed v8 incremental edits, continuous drums, generator + pad, feedback, modulation, frame formats and note identity."
  );
});

test("note transformation, idle suspension, wakeup and simultaneous slur ownership", async () => {
  const { Ensemble } = await import("../src/engine/ensemble");
  const { preset } = await import("./fixtures/presets");
  const setup = (g: any) => {
    const e = new Ensemble(48000);
    e.set(g);
    e.running = true;
    return e;
  };
  const run = (e: any, n: any) => e.render(new Float32Array(n), new Float32Array(n));
  const f = factory();
  f.nodes.push(make("event"), make("eventmap"));
  f.wires.push(
    ["eu.Gate", "event.On"],
    ["quant.Pitch", "event.Pitch"],
    ["event.Event", "eventmap.In"]
  );
  f.generator.event = "eventmap.Event";
  f.nodes[f.nodes.length - 1].p.Transpose = 2 / 3;
  const e = setup(f);
  run(e, 12);
  const h = e.parts[0].stacks[0];
  assert.equal(h.performance.bus.Pitch.v, h.signals["event.Event"].pitch + 12);
  assert.equal(h.performance.bus.Gate.v, 1);
  assert.equal(h.signals["note.Gate"].contract.cardinality, "voice");
  const g = preset("confluence");
  g.settings.sleep = true;
  g.notes[0] = [
    [0, 48, 0.05, 0.8],
    [1, 51, 2, 0.6],
  ];
  g.wires = [];
  g.mods = [];
  g.nodes = [make("osc"), make("out")];
  g.wires.push(["note.Pitch", "osc.Pitch"], ["osc.Out", "out.In"], ["note.Gate", "out.Gain"]);
  const a = setup(g);
  run(a, 1500);
  const first = a.parts[0].stacks[0],
    before = first.states.osc.a;
  assert(first.idle);
  run(a, 64);
  assert.equal(first.states.osc.a, before);
  run(a, 5500);
  assert(!first.idle);
  assert.notEqual(first.states.osc.a, before);
  const legato = preset("confluence");
  legato.notes[0] = [
    [0, 48, 0.25, 1, { id: "a", slur: true, to: "c" }],
    [0.25, 36, 1, 0.8, { id: "b" }],
    [0.25, 51, 1, 0.7, { id: "c" }],
  ];
  const connected = setup(legato);
  run(connected, 1800);
  assert.equal(connected.parts[0].events.pool[0].id, "c");
  assert.equal(connected.parts[0].events.pool[0].attack, false);
  console.log(
    "Passed note transformation, idle suspension, wakeup and simultaneous slur ownership."
  );
});

test("single-sketch graph, fixed speaker path, voice folding, channel control, modulation, send limit and removal", async () => {
  const { sketch, verify, addChannel, addSend, removeChannel, mixer, strips, sends } =
    await import("../src/library/sketch");
  const { bloom } = await import("./fixtures/presets");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { preset } = await import("./fixtures/presets");
  const { resolve } = await import("../src/engine/voices");
  const { Publisher, apply } = await import("../src/audio/updates");
  const g = bloom(),
    e = new Ensemble(48000);
  const render = (n = 128) => {
    const l = new Float32Array(n),
      r = l.slice();
    e.render(l, r);
    assert(l.every(Number.isFinite) && r.every(Number.isFinite));
    return [l, r];
  };
  const pub = new Publisher();
  let messages = 0;
  const work = {
    context: { sampleRate: 48000 },
    port: {
      postMessage(msg: any) {
        messages++;
        const d = structuredClone(msg);
        if (d.g) e.set(d.g);
        else if (d.changes) apply(e, d.changes);
        else e.setKnob(...(d.knob as import("../src/audio/protocol").Knob));
      },
    },
  };
  const send = () => {
    verify(g);
    pub.send(work, g);
  };
  send();
  e.running = true;
  assert(render()[0].some(Boolean));
  assert(!resolve(g).has("summer"));
  assert(!resolve(g).has(g.nodes.find((n: ModuleNode) => n.t === "sendin")!.id));
  const plans = e.parts[0].program;
  g.nodes[0].mini = true;
  send();
  assert.equal(messages, 1);
  assert.equal(e.parts[0].program, plans);
  strips(g).p.MainPan = 1;
  mixer(g).p.AVol = 0;
  send();
  const [l, r] = render();
  assert(!l.some(Boolean) && r.some(Boolean));
  strips(g).p.MainVol = 0;
  send();
  assert(!render()[1].some(Boolean));
  for (let i = 0; i < 2; i++) {
    addSend(g);
    send();
    render();
  }
  assert.throws(() => addSend(g));
  assert.equal(sends(g).length, 3);
  const aux = addChannel(g, undefined, "vca.Out");
  g.lanes[0].push({
    dest: "summer." + aux + "Vol",
    points: [
      [0, 0.6],
      [1, 0.6],
    ],
    on: true,
    shape: "Linear",
  });
  g.nodes.push(make("lfo"));
  g.mods.push({ src: "lfo.Out", dest: "summer." + aux + "Pan", curve: 1, depth: 0.5 });
  send();
  assert(render()[0].some(Boolean));
  assert.equal(e.parts[0].stacks[0].effective["summer." + aux + "Vol"], 0.6);
  assert.throws(() =>
    validate({
      ...g,
      mods: [{ src: "note.Velocity", dest: "strips.MainPan", curve: 1, depth: 0.5 }],
    })
  );
  for (const k of [aux, "B", "A", "C"]) {
    removeChannel(g, k);
    send();
    render();
  }
  assert(!render()[0].some(Boolean));
  assert.equal(g.lanes[0].length, 0);
  assert.deepEqual(sends(g), []);
  const other = sketch(preset("confluence"));
  verify(other);
  e.set(other);
  assert(render()[1].some(Boolean));
  strips(other).p.MainVol = 0;
  e.set(other);
  assert(!render()[1].some(Boolean));
  console.log(
    "Passed single-sketch graph, fixed speaker path, voice folding, channel control, modulation, send limit and removal."
  );
});
