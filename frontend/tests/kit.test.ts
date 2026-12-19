import type { ModuleNode, Mapping } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, types } from "../src/modules/modules";

// A kit in the text format: a synth pad, a sampler pad and a stereo bus.
const wireKit = [
  'Voltaflora kit 1 "Wire kit"',
  'Pad 1 {"name":"Deep","gate":120,"level":0.85,"pan":0,"choke":0}',
  "Add kick",
  "Connect note.Trigger to kick.Trigger",
  "Connect note.Velocity to kick.Velocity",
  "Connect note.Pitch to kick.Pitch",
  "Connect kick.Out to instrument",
  'Pad 2 {"name":"Snap"}',
  "Add sampler",
  "Configure sampler.sample 1",
  "Connect note.Trigger to sampler.Trigger",
  "Connect note.Gate to sampler.Gate",
  "Connect note.Pitch to sampler.Pitch",
  "Connect note.Velocity to sampler.Velocity",
  "Connect sampler.Stereo to instrument",
  'Kit bus "Stereo"',
  "Connect kit.Pair to instrument",
].join("\n");

test("staff pitch and key mapping, clefs, focused bar timing, note selection and shared editing controls", async () => {
  const { spelling, staffLayout } = await import("../src/sequencing/score");
  const { identity, defaults } = await import("../src/sequencing/music");
  const { bloom } = await import("./fixtures/presets");
  const { rollMarkup, pianoNav } = await import("../src/views/pianoRoll");
  const g = bloom(),
    notes = identity(g.notes[0]),
    sel = [notes[0]];
  const before = structuredClone(notes);
  const options = {
    g,
    notes,
    start: 0,
    end: 16,
    height: 340,
    width: 1006,
    step: 60,
    inset: 23,
    clef: "Grand",
    acc: "Key",
    root: 0,
    scale: "Minor",
  };
  const layout = staffLayout(options);
  assert.equal(layout.noteName(63), "E♭4");
  assert.equal(layout.movePitch(55, 1), 56);
  assert.equal(layout.pitchAt(layout.yFor(63)), 63);
  assert.equal(staffLayout({ ...options, acc: "0" }).pitchAt(layout.yFor(63)), 64);
  assert.equal(staffLayout({ ...options, acc: "1" }).pitchAt(layout.yFor(63)), 65);
  assert.equal(spelling(7, "Major").noteName(66), "F♯4");
  for (const clef of ["Grand", "Treble", "Bass"]) {
    const staff = staffLayout({ ...options, clef });
    for (const p of [36, 43, 48, 50, 51, 53, 55, 56, 58, 60, 62, 63, 65, 67, 68, 70, 72, 84]) {
      assert.equal(staff.pitchAt(staff.yFor(p)), p);
      assert.equal(staff.movePitch(p, 0), p);
    }
    const markup = staff.render(notes, new Set([notes[0][4].id]), ["#fff"], "#ffa");
    assert.doesNotMatch(markup, /NaN|undefined|Infinity/);
    assert.equal((markup.match(/data-midi=/g) || []).length, notes.length);
    assert.ok(markup.includes('data-resize="right"'));
  }
  const focused = staffLayout({ ...options, start: 16, end: 32, notes: [] });
  assert.equal(focused.xFor(16), layout.xFor(0));
  assert.equal(focused.xFor(20), layout.xFor(4));
  assert.deepEqual(notes, before);
  for (const page of ["Roll", "Score"]) {
    const markup = rollMarkup({
      g,
      config: defaults,
      sel,
      visible: notes,
      snap: "1/16",
      mode: 0,
      voice: 1,
      notation: page === "Score" ? { clef: "Grand", length: "1/8", acc: "Key" } : null,
    });
    assert.ok(
      markup.includes("1 selected") && markup.includes("prLane") && markup.includes("Note details")
    );
  }
  assert.ok(pianoNav(g, "", "Roll").includes("Import MIDI"));
  assert(!pianoNav(g, "", "Drums").includes("Import MIDI"));
  console.log(
    "Passed staff pitch and key mapping, clefs, focused bar timing, note selection and shared editing controls."
  );
});

test("modular kits, mixed pad voices, typed cross-patch events, chance, stereo sample data, isolated edits, kit/project text, removal and agent example", async () => {
  const { ensureKit, padPatch } = await import("../src/library/kit");
  const { bloom } = await import("./fixtures/presets");
  const { prepare, documentOf } = await import("../src/documents/documents");
  const { readDocument, describe } = await import("../src/documents/recipe");
  const { removePad } = await import("../src/sequencing/drumPatterns");
  const { pcm, importSample } = await import("../src/modules/percussion");
  const { Ensemble } = await import("../src/engine/ensemble");
  const song = bloom(),
    kit = ensureKit(song);
  const start = (g: any, samples = 128) => {
    const e = new Ensemble(48000);
    e.set(g);
    e.running = true;
    const l = new Float32Array(samples),
      r = new Float32Array(samples);
    e.render(l, r);
    assert.ok(l.every(Number.isFinite) && r.every(Number.isFinite));
    return e;
  };
  for (const row of song.drums) {
    row.hits = [];
    row.steps = {};
  }
  song.drums[0].hits = [0];
  song.drums[0].steps[0] = { vel: 0.65, pitch: 40, repeat: 3 };
  song.drums[1].hits = [0];
  kit.pads[1].patch = padPatch("snare");
  const a = kit.pads[1].patch;
  a.mods.push({ src: "pad1.Velocity", dest: "snare.Decay", depth: 0.2, curve: 1 });
  a.wires.push(["pad6.Event", "unpack.In"]);
  a.nodes.push(make("unpack"));
  song.mods.push({ src: "pad1.Gate", dest: "filter.Res", depth: 0.2, curve: 1 });
  const e = start(song);
  assert.ok(e.kit[0].part.peak > 0 && e.kit[1].part.peak > 0 && e.bus.peak > 0);
  assert.equal(e.kit[1].part.stacks[0].signals["pad1.Velocity"].v, 0.65);
  assert.equal(e.kit[0].signals.Ratchets.v, 3);
  assert.equal(e.kit[0].signals.Event.pitch, 40);
  assert.equal(e.monitor.signals["mainHeld.Pitch"].v, 48);
  assert.equal(e.monitor.signals["pad1.Gate"].v, 1);
  e.setKnob("sampler", "Gain", 0.3, 0);
  assert.equal(kit.pads[0].patch.nodes.find((n: ModuleNode) => n.t === "sampler").p.Gain, 0.3);
  assert.equal(kit.pads[2].patch.nodes.find((n: ModuleNode) => n.t === "sampler").p.Gain, 0.5);
  song.drums[0].steps[0].chance = 0;
  assert.equal(start(song).kit[0].part.peak, 0);
  song.drums[0].steps[0].chance = 100;
  const wav = await importSample(
    { name: "hit.wav", arrayBuffer: async () => new ArrayBuffer(0) },
    {
      decodeAudioData: async () => ({
        sampleRate: 48000,
        numberOfChannels: 2,
        length: 4,
        getChannelData: (i: any) => Float32Array.of(i ? -0.75 : 0.5, 0.5, 0.3, 0.2),
      }),
    }
  );
  const sampler = kit.pads[0].patch.nodes.find((n: ModuleNode) => n.t === "sampler");
  sampler.sample = wav;
  assert.equal(pcm(wav).right[0], -0.75);
  assert.ok(start(song).kit[0].part.peak > 0);
  for (const kind of ["kit", "project"]) {
    const source = describe(song, kind),
      d = readDocument(source);
    const restored = prepare(song, d).g;
    assert.equal(
      restored.kit.pads[0].patch.nodes.find((n: ModuleNode) => n.t === "sampler").sample.id,
      wav.id
    );
    assert.equal(restored.kit.pads[1].patch.mods[0].src, "pad1.Velocity");
    assert.equal(describe(restored, "drums"), describe(song, "drums"));
    assert.ok(start(restored).bus.peak > 0);
  }
  const loaded = prepare(song, readDocument(wireKit)).g;
  assert.equal(loaded.kit.bus.wires.filter((w: any) => w[0] === "kit.Pair").length, 1);
  assert.deepEqual(documentOf(song, "sketch"), documentOf(loaded, "sketch"));
  const bad = documentOf(song, "kit");
  bad.kit.pads[0].gate = -1;
  assert.throws(() => prepare(song, bad));
  removePad(song, 4);
  assert.ok(a.wires.some(([src]: any) => src === "pad5.Event"));
  console.log(
    "Passed modular kits, mixed pad voices, typed cross-patch events, chance, stereo sample data, isolated edits, kit/project text, removal and agent example."
  );
});

test("catalog coverage, compact note sockets, waveform handle targets, trim bounds, anchored zoom and forward/reverse playheads", async () => {
  const { categories } = await import("../src/components/catalog");
  const { zoom, trim, pointAt, windowOf } = await import("../src/samples/waveform");
  const { playheads } = await import("../src/audio/playheads");
  const { expressionBar } = await import("../src/views/views");
  const { bloom } = await import("./fixtures/presets");
  const { ensureKit } = await import("../src/library/kit");
  const { Ensemble } = await import("../src/engine/ensemble");
  const hidden = [
    "summer",
    "kit",
    "strips",
    "sendin",
    "sendout",
    "instout",
    "fxin",
    "fxout",
    "busin",
    "sidechain",
    "stereoout",
  ];
  assert.deepEqual(
    Object.values<any>(categories).join(" ").split(" ").sort(),
    Object.keys(types)
      .filter((k) => !hidden.includes(k))
      .sort()
  );
  const song = bloom(),
    n = ensureKit(song).pads[0].patch.nodes.find((n: ModuleNode) => n.t === "sampler");
  assert.equal(pointAt(n, 26, 9, 430, 125), "Start");
  assert.equal(pointAt(n, 404, 100, 430, 125), "End");
  assert.equal(pointAt(n, 200, 120, 430, 125), "overview");
  zoom(n, 4, 0.25);
  const v = windowOf(n);
  assert.equal(v.left + v.span * 0.25, 0.25);
  assert.equal(v.span, 0.25);
  zoom(n, 0.25);
  assert.equal(v.left, 0);
  n.p.Start = trim(n, "Start", 0.25);
  n.p.End = trim(n, "End", 0.75);
  assert.ok(trim(n, "End", 0) > 0.25 && trim(n, "Start", 1) < 0.75);
  assert.equal(pointAt(n, 108, 50, 430, 125), "Start");
  assert.equal(pointAt(n, 322, 50, 430, 125), "End");
  const basic = () => expressionBar(song, false, null, "pad1", "");
  assert.ok(!basic().includes("note.Bend") && basic().includes("note.Trigger"));
  song.mods.push({ src: "note.Bend", dest: "filter.Cutoff", curve: 1, depth: 0.1 });
  assert.ok(basic().includes("note.Bend"));
  song.drums[0].hits = [0];
  const e = new Ensemble(48000);
  function step(frames: number) {
    e.render(new Float32Array(frames), new Float32Array(frames));
    return playheads(e.kit[0].part).sampler?.[0];
  }
  e.set(song);
  e.running = true;
  assert.ok(Math.abs(step(3600) - 0.35) < 0.0001);
  assert.equal(step(15000), undefined);
  n.p.Reverse = 1;
  e.kit = [];
  e.parts = [];
  e.pos[0] = 0;
  e.set(song);
  assert.ok(Math.abs(step(3600) - 0.65) < 0.0001);
  console.log(
    "Passed catalog coverage, compact note sockets, waveform handle targets, trim bounds, anchored zoom and forward/reverse playheads."
  );
});

test("Trigger labels, typed patch and kit round trips, legacy wire and modulation paths, and escaped help", async () => {
  const { readDocument, describe } = await import("../src/documents/recipe");
  const { documentOf, prepare } = await import("../src/documents/documents");
  const { bloom } = await import("./fixtures/presets");
  const { ensureKit } = await import("../src/library/kit");
  const { expressionBar } = await import("../src/views/views");
  const { help } = await import("../src/components/hints");
  const song = bloom();
  ensureKit(song);
  song.mods.push({
    src: "pad1.Trigger",
    via: "mainHeld.Trigger",
    dest: "filter.Cutoff",
    depth: 0.4,
    curve: 1,
  });
  const text = describe(song, "project", "Onset");
  assert.match(text, /Connect note\.Trigger to sampler\.Trigger/);
  assert.doesNotMatch(text, /\.Onset/);
  // Downgrade only the old note source ports, never a sampler's own Trigger input.
  const legacy = (s: string) => s.replace(/(note|pad1|mainHeld)\.Trigger/g, "$1.Onset");
  for (const src of [legacy(text), legacy(JSON.stringify(documentOf(song, "project", "Onset")))]) {
    const doc = readDocument(src);
    const { g } = prepare(song, doc);
    assert.equal(g.projectName, "Onset");
    assert.ok(
      g.kit.pads[0].patch.wires.some(
        ([a, b]: any) => a === "note.Trigger" && b === "sampler.Trigger"
      )
    );
    assert.ok(
      g.mods.some((m: Mapping) => m.src === "pad1.Trigger" && m.via === "mainHeld.Trigger")
    );
    assert.doesNotMatch(describe(g, "project"), /\.Onset/);
  }
  const bar = expressionBar(song, true, null, "pad1", "");
  assert.match(bar, /data-port="pad1.Trigger"/);
  assert.match(bar, /data-port="note.Trigger"/);
  assert.match(bar, /2 ms pulse/);
  assert.match(bar, /Stays high while the note is held/);
  assert.doesNotMatch(bar, /Onset/);
  assert.doesNotMatch(help({ title: '"><img src=x>' }), /<img/);
  console.log(
    "Passed Trigger labels, typed patch and kit round trips, legacy wire and modulation paths, and escaped help."
  );
});

test("stable project identity, isolated pad and main loads, validation, and confirmation destinations", async () => {
  const { bloom } = await import("./fixtures/presets");
  const { ensureKit, padPatch } = await import("../src/library/kit");
  const { nameOf, documentOf, prepare } = await import("../src/documents/documents");
  const { loadTarget } = await import("../src/views/fileDesk");
  const song = bloom();
  ensureKit(song);
  assert.equal(nameOf(song, "project"), "Untitled project");
  song.projectName = "Night orchard";
  song.kit.pads[1].pan = 0.35;
  const patch = padPatch("osc");
  const doc = { voltaflora: 1, kind: "patch", name: "Bell", patch };
  const before = structuredClone(song);
  const pad = prepare(song, doc, null, "A", 1);
  assert.deepEqual(song, before);
  assert.equal(pad.padIndex, 1);
  assert.equal(pad.g.kit.pads[1].patch.name, "Bell");
  assert.equal(pad.g.kit.pads[1].pan, 0.35);
  assert.equal(pad.g.kit.pads[0].patch.name, before.kit.pads[0].patch.name);
  assert.equal(pad.g.name, song.name);
  assert.deepEqual(pad.g.wires, song.wires);
  assert.equal(loadTarget(song, "patch", pad.padIndex).destination, "Drum pad 02");
  assert.equal(loadTarget(song, "patch", 0).replaces, song.kit.pads[0].patch.name);
  assert.equal(loadTarget(song, "patch", null, "B").destination, "Main instrument · Bank B");
  assert.equal(loadTarget(song, "project", 0).replaces, "Night orchard");
  assert.throws(() => prepare(song, doc, null, "A", 99), /unavailable/);
  const main = prepare(song, doc);
  assert.equal(main.g.name, "Bell");
  assert.equal(main.g.kit.pads[1].patch.name, song.kit.pads[1].patch.name);
  assert.equal(nameOf(main.g, "project"), "Night orchard");
  const project = documentOf(main.g, "project");
  assert.equal(prepare(song, project).g.projectName, "Night orchard");
  console.log(
    "Passed stable project identity, isolated pad and main loads, validation, and confirmation destinations."
  );
});
