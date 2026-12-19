import type { ModuleNode } from "../src/engine/model";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import assert from "node:assert/strict";
import { factory } from "./fixtures/presets";

test("independent drum patterns, linked hits, rest, clone, kit edits, loop, solo, scratch isolation and serialization", async () => {
  const { bloom } = await import("./fixtures/presets");
  const { assignDrum, drumNumber, drumLane, writableLane, addPad, removePad, checkDrumPatterns } =
    await import("../src/sequencing/drumPatterns");
  const { assignPattern, resizeSong } = await import("../src/sequencing/patterns");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { applyBeat, drumMarkup } = await import("../src/views/drumEditor");
  const g = bloom();
  g.bpm = 120;
  g.swing = { feel: "8th swing", amount: 67 };
  g.drums[0].hits = [0];
  g.drums[0].steps = { 0: { vel: 0.3 } };
  assignPattern(g, 1, 1);
  assert.equal(drumNumber(g, 1), 1);
  assert.equal(assignDrum(g, 1, "unique"), 2);
  writableLane(g, 1, 0).steps[0].vel = 0.8;
  assert.equal(drumLane(g, 1, 0).steps[0].vel, 0.3);
  assert.deepEqual(g.patterns.order, [1, 1]);
  resizeSong(g, 4);
  assignDrum(g, 2, 0);
  assignDrum(g, 3, 1);
  assert.deepEqual(g.drumPatterns.order, [1, 2, 0, 1]);
  assert.equal(drumLane(g, 0, 0), null);
  assert.equal(writableLane(g, 3, 0), writableLane(g, 0, 0));
  const tick = (e: any, n: any) => e.render(new Float32Array(n), new Float32Array(n));
  const e = new Ensemble(2400);
  e.set(g);
  e.running = true;
  tick(e, 2);
  const kick = e.kit[0];
  assert.equal(kick.vol, 0.3);
  tick(e, 4800);
  assert.equal(kick.vol, 0.8);
  tick(e, 4800);
  assert.equal(kick.event.id, 2);
  tick(e, 4800);
  assert.equal(kick.vol, 0.3);
  assert.equal(kick.event.id, 3);
  tick(e, 4800);
  assert.equal(kick.event.id, 4);
  g.drums[1].solo = true;
  e.set(g);
  assert.equal(e.kit[0].silent, true);
  assert.equal(!!e.kit[1].silent, false);
  g.drums[1].muted = true;
  e.set(g);
  assert.equal(e.kit[1].silent, true);
  g.loop = [1, 3];
  const loop = new Ensemble(2400);
  loop.set(g);
  loop.running = true;
  tick(loop, 9603);
  assert.equal(loop.bar, 1);
  assert.equal(loop.kit[0].event.id, 2);
  const scratch = new Ensemble(2400);
  scratch.mode = 1;
  scratch.set(g);
  scratch.running = true;
  tick(scratch, 4802);
  assert.equal(scratch.kit[0].event.id, 0);
  assert.equal(scratch.bar, 0);
  assert.deepEqual(writableLane(g, 2, 3).hits, []);
  assert.equal(drumNumber(g, 2), 3);
  const i = addPad(g, 6);
  applyBeat(g, 2, "Broken beat");
  assert.ok(writableLane(g, 2, i).hits.length);
  assert.deepEqual(writableLane(g, 0, i).hits, []);
  assert.deepEqual(writableLane(g, 0, 0).hits, [0]);
  removePad(g, i);
  const saved = JSON.parse(JSON.stringify(g));
  checkDrumPatterns(saved, () => {});
  assert.ok(drumMarkup(saved, 2).includes("Beat 03"));
  saved.drumPatterns.order[1] = 17;
  assert.throws(() => checkDrumPatterns(saved, () => {}));
  console.log(
    "Passed independent drum patterns, linked hits, rest, clone, kit edits, loop, solo, scratch isolation and serialization."
  );
});

test("invalid import diagnostics and atomic rejection", async () => {
  const { bloom } = await import("./fixtures/presets");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { preset } = await import("./fixtures/presets");
  const { pollen } = await import("./fixtures/presets");
  const { describe, readDocument, fencedDocument } = await import("../src/documents/recipe");
  const pages = Object.fromEntries(
    ["agent-guide", "agent-reference", "example.patch", "example.project"].map((name) => [
      name,
      readFileSync(new URL("../public/" + name + ".md", import.meta.url), "utf8"),
    ])
  );
  // Each example page carries its document in one fenced block.
  const sample = fencedDocument(pages["example.patch"]) + "\n";
  const exampleProject = fencedDocument(pages["example.project"]) + "\n";
  const { documentOf, fromLegacy, patchOf, partOf, prepare, labels } =
    await import("../src/documents/documents");
  const { put } = await import("../src/views/fileDesk");
  const base = bloom();
  const song = prepare(base, readDocument(exampleProject)).g;
  assert.equal(song.notes[0].length, 8);
  assert.deepEqual(song.drumPatterns.order, [1, 2]);
  song.loops = [
    {
      notes: structuredClone(song.notes[1]),
      lanes: [
        {
          dest: "osc.Tune",
          on: true,
          shape: "Step",
          points: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
    },
  ];
  song.loop = [1, 2];
  const original = structuredClone(song);
  const music = documentOf(song, "sketch");
  const patch = readDocument(sample);
  assert.equal(patch.kind, "patch");
  assert.ok(!("drums" in patch.patch) && !("notes" in patch.patch));
  const sound = prepare(song, patch).g;
  assert.equal(sound.name, "Copper Rain");
  assert.deepEqual(documentOf(sound, "sketch"), music);
  assert.equal(sound.volume, song.volume);
  const forged = structuredClone(patch);
  Object.assign(forged.patch, {
    notes: [[], []],
    drums: [],
    bpm: 40,
    patterns: null,
    volume: 0,
    sketchName: "Lost",
  });
  assert.deepEqual(documentOf(prepare(song, forged).g, "sketch"), music);
  const rack = patchOf(sound);
  const newMusic = prepare(sound, documentOf(base, "sketch")).g;
  assert.deepEqual(patchOf(newMusic), rack);
  assert.deepEqual(newMusic.notes, base.notes);
  assert.equal(newMusic.volume, sound.volume);
  assert.deepEqual(song, original);
  const drums = readDocument(
    'Voltaflora drums 1 "Break"\nBars 3\nMeter 7/8\nDrum order 1 0 1\nBeat 1\nHits 1 at 0 10\nHit 2 at 4 velocity 0.9 chance 75 ratchets 2'
  );
  const beat = prepare(song, drums).g;
  assert.deepEqual(beat.meter, [4, 4]);
  assert.equal(beat.bars, 3);
  assert.deepEqual(beat.notes, song.notes);
  assert.deepEqual(beat.patterns.order, [1, 1, 0]);
  assert.equal(beat.drumPatterns.bank[1][1].steps[24].repeat, 2);
  const melody = readDocument(
    'Voltaflora notes 1 "Theme"\nPlay Bb3 at 4/3 for 2 velocity 0.6 slur'
  );
  const edit = prepare(beat, melody).g;
  assert.deepEqual(edit.notes[0][0], [4 / 3, 58, 2, 0.6, { slur: true }]);
  assert.deepEqual(edit.notes[1], beat.notes[1]);
  assert.deepEqual(edit.drumPatterns, beat.drumPatterns);
  assert.deepEqual(edit.drums, beat.drums);
  assert.deepEqual(patchOf(edit), patchOf(beat));
  assert.equal(edit.bars, 3);
  assert.deepEqual(
    put(put([patch], { ...drums, name: patch.name }), patch).map((x) => x.kind),
    ["patch", "drums"]
  );
  console.log(
    "Passed independent patch, sketch, notes and drums, preserved scratchpad and linked patterns, and same-name saves."
  );
  assert.match(sample, /^Voltaflora patch 1 /);
  assert.match(exampleProject, /^Voltaflora project 1 /);
  // The guide names its companion pages. Plain ASCII reads the same under any charset.
  for (const [name, text] of Object.entries(pages)) {
    assert.ok(name === "agent-guide" || pages["agent-guide"].includes(name + ".md"), name);
    assert.match(text, /^[\n\x20-\x7e]*$/, name);
  }
  for (const old of [
    base,
    factory(),
    pollen(),
    ...["confluence", "complex", "mycelium", "prism"].map(preset),
  ]) {
    const legacy = fromLegacy(old);
    const saved = prepare(base, legacy).g;
    assert.deepEqual(documentOf(prepare(song, partOf(legacy, "patch")).g, "sketch"), music);
    for (const k in labels) {
      const doc = documentOf(saved, k);
      assert.deepEqual(readDocument(JSON.stringify(doc)), JSON.parse(JSON.stringify(doc)));
      const a = prepare(base, readDocument(JSON.stringify(doc))).g;
      const b = prepare(base, readDocument(describe(saved, k))).g;
      assert.equal(describe(b, k), describe(a, k));
    }
  }
  const advanced =
    sample +
    'Configure bell.modWave "Saw"\nConfigure bell.back -0.35\nSet strips.MainVol to +6 dB\nAutomate tone.Cutoff Smooth [[0,0.4],[1,0.2]]\nAutomate scratch tone.Res Step off [[0,0],[1,1]]\n';
  const modified = prepare(song, readDocument(advanced)).g;
  const other = patchOf(base);
  for (const src of [
    JSON.stringify(documentOf(modified, "project", "Session", other, "B")),
    describe(modified, "project", "Session", other, "B"),
  ]) {
    const d = readDocument(src);
    const { g, alternate, bank } = prepare(base, d);
    assert.equal(g.projectName, "Session");
    assert.equal(g.sketchName, "Dusk");
    assert.equal(bank, "B");
    assert.equal(alternate!.name, "Daybreak");
    assert.equal(g.name, "Copper Rain");
    assert.equal(g.nodes.find((n: ModuleNode) => n.t === "complex").modWave, "Saw");
    assert.deepEqual(g.lanes, modified.lanes);
    assert.equal(g.notes[0].length, 8);
    assert.deepEqual(g.notes[0][3][4].slides, [
      [0.5, 0],
      [1, -2],
    ]);
    assert.deepEqual(g.loop, [1, 2]);
    assert.deepEqual(g.loops[0].lanes, song.loops[0].lanes);
    assert.equal(g.drumPatterns.bank[2][2].steps[84].repeat, 3);
    assert.equal(g.volume, song.volume);
    for (const k of ["patch", "notes", "drums", "sketch"]) assert.equal(partOf(d, k).kind, k);
  }
  const audio = structuredClone(sound);
  for (const drum of audio.drums) drum.muted = true;
  const player = new Ensemble(12000);
  player.set(audio);
  player.running = true;
  const l = new Float32Array(6000),
    r = l.slice();
  player.render(l, r);
  for (const channel of [l, r])
    assert.ok(channel.every(Number.isFinite) && channel.some((x) => Math.abs(x) > 0.001));
  console.log(
    "Passed JSON and command text across all seven presets, full A/B session, automation and audible example patch."
  );
  for (const bad of [
    "Add nonexistent",
    "Set tone.Frequence to 2",
    "Set tone.Res to 99",
    "Connect note.Gate to bell.Missing",
    "Play C4 at 1 for 3",
    "Map note.Gate to tone.Res by 2",
  ]) {
    assert.throws(() => readDocument(sample + bad), /Line \d+/);
  }
  assert.throws(() => readDocument('{"__proto__":{"unsafe":1}}'));
  assert.throws(() => readDocument('Voltaflora project 1 "Incomplete"\nPatch "X"\nAdd osc'));
  assert.throws(() => prepare(song, readDocument(sample + "Voices 17")));
  assert.throws(() =>
    prepare(song, readDocument(sample + "Automate tone.Res Step [[0,1],[0.6,0]]"))
  );
  assert.throws(() => prepare(song, { ...drums, bars: 5 }));
  assert.deepEqual(song, original);
  console.log("Passed invalid import diagnostics and atomic rejection.");
});

test("hit selection, painting, Shift erase, and right-drag range, isolation and reversal on all four drum axes", async () => {
  const { hitStroke } = await import("../src/views/drumEditor");
  const left = { button: 0 },
    right = { button: 2 },
    remove = { ...left, shiftKey: true };
  const original: Record<string, number> = {
    vel: 0.4,
    chance: 75,
    repeat: 3,
    shift: -24,
    pitch: 48,
    sound: 1,
  };
  const lane = { hits: [0, 12], steps: { 0: { ...original }, 12: { vel: 0.6 } } };
  const snapshot = structuredClone(lane);
  const select = hitStroke(lane, 0, "Chance", left);
  assert.equal(select.changed, false);
  select.apply(0, 0, 0);
  assert.equal(select.changed, false);
  select.apply(6, 0, 0);
  assert.equal(select.changed, true);
  assert.deepEqual(select.d.hits, [0, 12, 6]);
  assert.deepEqual(select.d.steps[0], original);
  const silent = hitStroke(lane, 6, "Chance", right);
  silent.apply(6, 20, 0.2);
  assert.equal(silent.changed, false);
  assert.deepEqual(silent.d, lane);
  const erase = hitStroke(lane, 0, "Ratchets", remove);
  erase.apply(0, 0, 0);
  assert.deepEqual(erase.d, { hits: [12], steps: { 12: { vel: 0.6 } } });
  erase.apply(12, 0, 0);
  assert.deepEqual(erase.d, { hits: [], steps: {} });
  const curve = hitStroke(lane, 0, "Chance", left, true);
  curve.apply(6, 20, 0.4);
  curve.apply(12, 20, 0.4);
  assert.deepEqual(curve.d.hits, lane.hits);
  assert.deepEqual(curve.d.steps[12], { vel: 0.6, chance: 40 });
  for (const [axis, k, low, high, delta, expected] of [
    ["Velocity", "vel", 1 / 127, 1, -30, 82 / 127],
    ["Chance", "chance", 0, 100, 30, 50],
    ["Ratchets", "repeat", 1, 8, -30, 5],
    ["Nudge", "shift", -240, 240, -30, 96],
  ]) {
    for (const graph of [false, true]) {
      const stroke = hitStroke(lane, 0, axis, right, graph);
      assert.equal(stroke.changed, false);
      for (const [dy, value] of [
        [1000, low],
        [-1000, high],
        [delta, expected],
        [0, original[k]],
      ]) {
        // Horizontal drift never transfers the edit to another hit.
        stroke.apply(12, dy, 0.92);
        assert.equal(stroke.changed, dy !== 0);
        assert.deepEqual(stroke.d.steps[0], { ...original, [k]: value });
        assert.deepEqual(stroke.d.steps[12], lane.steps[12]);
        assert.deepEqual(lane, snapshot);
      }
    }
  }
  const defaults = hitStroke({ hits: [0] }, 0, "Nudge", right);
  defaults.apply(0, 6, 0);
  assert.equal(defaults.d.steps[0].shift, -24);
  defaults.apply(0, 0, 0);
  assert.equal(defaults.changed, false);
  assert.ok(!("shift" in defaults.d.steps[0]));
  console.log(
    "Passed hit selection, painting, Shift erase, and right-drag range, isolation and reversal on all four drum axes."
  );
});
