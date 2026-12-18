import { test } from "vitest";
import assert from "node:assert/strict";
import { Rack } from "./workletHarness";

test("piano roll selection transforms, folding, expression, isolated note preview and ruler seek", async () => {
  const { rollPitches, shiftNotes, laneAmount, applyLane } = await import("../src/views/pianoRoll");
  const chord: any[][] = [
    [0, 60, 2, 0.75, { id: "a", slur: true, to: "b" }],
    [0, 64, 2, 0.6, { id: "b" }],
  ];
  const rows = rollPitches(0, "Minor", true, chord);
  assert(rows.includes(64) && !rows.includes(61)); // Keep the borrowed third.
  shiftNotes(chord, 30, -1, "", 16, rows, 1);
  assert.deepEqual(
    chord.map((n) => n.slice(0, 3)),
    [
      [14, 62, 2],
      [14, 65, 2],
    ]
  );
  shiftNotes(chord, 4, 0, "left", 16, rows, 1);
  assert.deepEqual(
    chord.map((n) => n.slice(0, 3)),
    [
      [15, 62, 1],
      [15, 65, 1],
    ]
  );
  shiftNotes(chord, -20, 0, "", 16, rows, 1);
  shiftNotes(chord, 2 / 3, 0, "right", 16, rows, 1 / 3);
  assert.equal(chord[1][2], 400 / 240);
  applyLane(chord[0], "Velocity", 0);
  applyLane(chord[0], "Bend", 0.25);
  assert.equal(laneAmount(chord[0], "Velocity"), 1 / 127);
  assert.equal(chord[0][4].bend, -0.5);
  assert.equal(laneAmount(chord[0], "Bend"), 0.25);
  assert.equal(chord[0][4].to, "b");
  assert.equal(chord[1][3], 0.6);

  const { bloom } = await import("../src/library/sketch");
  const proc = new Rack(),
    msg = (data: any) => proc.port.onmessage({ data: structuredClone(data) });
  const g = bloom();
  msg({ g });
  const saved = structuredClone(proc.engine.g.notes);
  msg({ seek: 0.5 });
  msg({ preview: { pitch: 60, velocity: 0.8 } });
  const out = [[new Float32Array(128), new Float32Array(128)]];
  let sounded = false;
  for (let i = 0; i < 140; i++) {
    proc.process([], out);
    assert(out[0].every((channel) => channel.every(Number.isFinite)));
    if (out[0][0].some((x) => Math.abs(x) > 0.0001)) sounded = true;
  }
  assert(sounded);
  assert.equal(proc.audition, null);
  assert.equal(proc.engine.pos[0], 0.5);
  assert.deepEqual(proc.engine.g.notes, saved);
  assert(!proc.scratch);
  msg({ mode: 0, run: true });
  proc.process([], out);
  assert(proc.engine.parts[0].events.pool.some((v: any) => v.state === "held" && v.pitch === 58));
  msg({ mode: 1, run: true });
  const main = proc.engine.pos[0];
  msg({ preview: { pitch: 69, velocity: 0.5 } });
  proc.process([], out);
  assert(proc.scratch.pos[1] > 0);
  assert.equal(proc.engine.pos[0], main);
  assert.deepEqual(proc.engine.g.notes, saved);
  console.log(
    "Passed piano roll selection transforms, folding, expression, isolated note preview and ruler seek."
  );
});

test("continuous polyphonic pitch slides, linked patterns, variations, loop wrap, meter, saved data and slur identity", async () => {
  const { bloom } = await import("../src/library/sketch");
  const { assignPattern, editNotes, expand, checkPatterns, resizeSong } =
    await import("../src/sequencing/patterns");
  const { drawSlide, slidePitch, validSlide } = await import("../src/sequencing/slides");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { identity } = await import("../src/sequencing/music");
  const song = bloom();
  const base: [number, number, number, number, Record<string, any>] = [
      0,
      60,
      4,
      0.8,
      { id: "glide", bend: 0.5 },
    ],
    note = structuredClone(base);
  drawSlide(note, base, 2, 4, 72);
  assert(validSlide(note[4].slides));
  assert(
    !validSlide([
      [0.5, 3],
      [0.4, 5],
    ])
  );
  assert.equal(slidePitch(60, note[4].slides, 0.5), 60);
  assert.equal(slidePitch(60, note[4].slides, 0.75), 66);
  assert.equal(slidePitch(60, note[4].slides, 1), 72);
  const fall = structuredClone(note);
  drawSlide(fall, note, 4, 6, 53);
  assert.equal(slidePitch(60, fall[4].slides, 0.5), 66);
  assert.equal(slidePitch(60, fall[4].slides, 1), 53);
  song.bpm = 120;
  song.notes[0] = [note, [0, 48, 4, 0.6, { id: "constant" }]];
  for (let i = 1; i < 4; i++) assignPattern(song, i, 1);
  assignPattern(song, 1, 2);
  assert.deepEqual(song.patterns.order, [1, 2, 1, 1]);
  assert.equal(song.notes[0].length, 6);
  assert.equal(new Set(song.notes[0].map((n) => n[4]!.id)).size, 6);
  const scratch = structuredClone(song.notes[1]);
  editNotes(song, () => song.notes[0].push(...identity([[16, 47, 3, 0.8]])));
  editNotes(song, () => (song.notes[0].find((n) => n[0] === 32 && n[1] === 60)![3] = 0.65));
  assert.equal(song.notes[0].filter((n) => n[3] === 0.65).length, 3);
  assert.deepEqual(song.notes[1], scratch);
  const loaded = JSON.parse(JSON.stringify(song));
  loaded.notes[0] = [];
  checkPatterns(loaded, (ns: any) =>
    assert(ns.every((n: any) => !n[4].slides || validSlide(n[4].slides)))
  );
  assert.deepEqual(loaded.notes[0], song.notes[0]);
  const ensemble = new Ensemble(48000);
  ensemble.set(loaded);
  ensemble.running = true;
  const tick = (n: any) => ensemble.render(new Float32Array(n), new Float32Array(n));
  tick(18001);
  const voice = (p: any) =>
    ensemble.parts[0].stacks.find(
      (h: any) => ensemble.parts[0].events.pool[h.slot].pitch === p && h.performance.bus.Gate.v
    ).performance.bus;
  assert.equal(voice(60).Pitch.v, 66);
  assert.equal(voice(60).Bend.v, 0.375);
  assert.equal(voice(60).Gate.v, 1);
  assert.equal(voice(60).Trigger.v, 0);
  assert.equal(voice(48).Pitch.v, 48);
  loaded.loop = [1, 3];
  ensemble.set(loaded);
  assert.equal(ensemble.bar, 1);
  tick(2);
  assert.equal(voice(47).Gate.v, 1);
  ensemble.bar = 2;
  ensemble.pos[0] = 1 - ensemble.delta * 0.5;
  tick(2);
  assert.equal(ensemble.bar, 1);
  assert.equal(voice(47).Gate.v, 1);
  assignPattern(song, 2, "unique");
  assert.deepEqual(song.patterns.order, [1, 2, 3, 1]);
  editNotes(song, () => (song.notes[0] = song.notes[0].filter((n) => n[0] !== 32)));
  assert.deepEqual(
    song.notes[0].map((n) => n[0]),
    [0, 0, 16, 48, 48]
  );
  assignPattern(song, 1, 0);
  assert(!song.notes[0].some((n) => n[0] === 16));
  assignPattern(song, 1, 2);
  assert(song.notes[0].some((n) => n[0] === 16));
  resizeSong(song, 2);
  resizeSong(song, 4);
  song.meter = [3, 4];
  expand(song);
  assert.deepEqual(
    song.notes[0].map((n) => n[0]),
    [0, 0, 12, 36, 36]
  );
  const connected = bloom();
  connected.notes[0] = [
    [0, 60, 1, 0.8, { id: "first", slur: true, to: "second" }],
    [1, 62, 1, 0.8, { id: "second" }],
  ];
  assignPattern(connected, 1, 1);
  assert.equal(connected.notes[0][2][4]!.to, connected.notes[0][3][4]!.id);
  assert.notEqual(connected.notes[0][0][4]!.to, connected.notes[0][3][4]!.id);
  console.log(
    "Passed continuous polyphonic pitch slides, linked patterns, variations, loop wrap, meter, saved data and slur identity."
  );
});

test("independent MIDI pitch bends, held chord tones and channel reuse", async () => {
  const { midi, readMidi } = await import("../src/sequencing/midi");
  const { slidePitch } = await import("../src/sequencing/slides");
  const ns: import("../src/engine/model").Note[] = [
    [
      0,
      60,
      4,
      0.8,
      {
        slides: [
          [0.75, 0],
          [1, 7],
        ],
      },
    ],
    [
      0,
      62,
      4,
      0.7,
      {
        slides: [
          [0.5, -12],
          [1, 0],
        ],
      },
    ],
    [0, 48, 4, 0.9],
    [4, 65, 2, 0.9, { slides: [[1, -5]] }],
  ];
  const written = midi({ meter: [4, 4], bpm: 120, notes: [ns] });
  const read = readMidi(written.buffer);
  assert.equal(read.length, 4);
  for (const n of ns) {
    const got = read.find((a) => a[1] === n[1]);
    for (const u of [0, 0.25, 0.5, 0.75, 0.875, 1])
      assert(
        Math.abs(slidePitch(got![1], got![4]?.slides, u) - slidePitch(n[1], n[4]?.slides, u)) <
          0.025
      );
  }
  console.log("Passed independent MIDI pitch bends, held chord tones and channel reuse.");
});

test("assign patterns and replace bars", async () => {
  const { assignPattern, replaceBars } = await import("../src/sequencing/patterns");
  const { bloom } = await import("../src/library/sketch");
  const g = bloom();
  for (let i = 1; i < 4; i++) assignPattern(g, i, 1);
  replaceBars(g, 1, 3, [
    [16, 55, 1, 0.5],
    [32, 56, 1, 0.75],
  ]);
  assert.deepEqual(g.patterns.order, [1, 2, 3, 1]);
  assert.deepEqual(
    g.notes[0].filter((n) => n[0] >= 16 && n[0] < 48).map((n) => n[1]),
    [55, 56]
  );
  assert.equal(g.notes[0].length, 16);
});

test("relative velocity dragging, MIDI bounds and reversal", async () => {
  const { dragVelocity } = await import("../src/views/pianoRoll");
  const notes = [
    [0, 48, 1, 81 / 127, { id: "a" }],
    [0, 55, 3, 102 / 127, { id: "b" }],
  ];
  const initial = notes.map((n) => n[3]);
  dragVelocity(notes, initial, -70);
  assert.deepEqual(
    notes.map((n) => n[3]),
    [1, 1]
  );
  dragVelocity(notes, initial, 40);
  assert.deepEqual(notes, [
    [0, 48, 1, 41 / 127, { id: "a" }],
    [0, 55, 3, 62 / 127, { id: "b" }],
  ]);
  dragVelocity(notes, initial, 130);
  assert.deepEqual(
    notes.map((n) => n[3]),
    [1 / 127, 1 / 127]
  );
  console.log("Passed relative velocity dragging, MIDI bounds and reversal.");
});

test("swing timing, straight reset, odd meters, simultaneous note and kit onset, live updates and MIDI timing", async () => {
  const { bloom } = await import("../src/library/sketch");
  const { groove, feels, checkSwing } = await import("../src/sequencing/groove");
  const { count } = await import("../src/sequencing/rhythm");
  const { midi, readMidi } = await import("../src/sequencing/midi");
  const { Ensemble } = await import("../src/engine/ensemble");
  const g = bloom();
  assert.equal(groove(g), null);
  assert.throws(() => checkSwing({ feel: "other", amount: 10 }));
  assert.throws(() => checkSwing({ feel: "Push", amount: -1 }));
  for (const meter of [
    [4, 4],
    [6, 8],
    [7, 16],
    [3, 4],
    [1, 16],
  ]) {
    for (const feel in feels) {
      const doc = { meter, swing: { feel, amount: 100 } },
        len = count(doc),
        clock = groove(doc);
      let prev = -1;
      for (let i = 0; i <= 2 * len * 24; i++) {
        const t = i / 24,
          x = clock!.time(t);
        assert.ok(x > prev);
        assert.ok(Math.abs(clock!.position(x) - t) < 1e-9);
        if (t % len === 0) assert.equal(x, t);
        prev = x;
      }
    }
  }
  g.bpm = 120;
  g.notes[0] = [[1, 60, 1, 0.8]];
  g.drums[0].hits = [6];
  const engine = new Ensemble(48000);
  engine.set(g);
  engine.running = true;
  const score = () => engine.parts[0].events.programs[0][0];
  assert.equal(score().start, 6000);
  g.swing = { feel: "16th swing", amount: 100 };
  engine.set(g);
  assert.deepEqual([score().start, score().end], [8000, 12000]);
  const play = (n: any) => engine.render(new Float32Array(n), new Float32Array(n));
  play(8000);
  const gate = () => engine.parts[0].events.pool[0].state;
  assert.equal(gate(), "idle");
  assert.equal(engine.kit[0].next, 0);
  play(1);
  assert.equal(gate(), "held");
  assert.ok(engine.kit[0].fired);
  assert.deepEqual(readMidi(midi(g).buffer)[0].slice(0, 3), [4 / 3, 60, 2 / 3]);
  assert.deepEqual(g.notes[0][0].slice(0, 3), [1, 60, 1]);
  g.swing = { feel: "Lilt", amount: 0 };
  engine.set(g);
  assert.equal(score().start, 6000);
  console.log(
    "Passed swing timing, straight reset, odd meters, simultaneous note and kit onset, live updates and MIDI timing."
  );
});
