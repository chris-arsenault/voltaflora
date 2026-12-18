import { expect, test } from "vitest";
import type { Note } from "../src/engine/model";
import { Ensemble } from "../src/engine/ensemble";
import { documentOf, prepare } from "../src/documents/documents";
import { describe, readDocument } from "../src/documents/recipe";
import { bloom } from "../src/library/sketch";
import { midi, readMidi } from "../src/sequencing/midi";
import { generate, scales } from "../src/sequencing/music";
import {
  formatPitch,
  inScale,
  isMicrotonalScale,
  rollRows,
  rowIndex,
  rowPosition,
  scaleGroups,
} from "../src/sequencing/scales";
import { spelling, staffLayout } from "../src/sequencing/score";
import { slidePitch } from "../src/sequencing/slides";
import { rollPitches, shiftNotes } from "../src/views/pianoRoll";

test("scale catalog includes modal, world, and microtonal Arabic maqam scales", () => {
  expect(scaleGroups.map((g) => g.label)).toEqual([
    "Modes & Diatonic",
    "Pentatonic & Symmetric",
    "Arabic Maqam & Microtonal",
  ]);
  for (const required of [
    "Major",
    "Minor",
    "Harmonic minor",
    "Melodic minor",
    "Dorian",
    "Phrygian",
    "Phrygian dominant",
    "Double harmonic",
    "Lydian",
    "Mixolydian",
    "Locrian",
    "Pentatonic",
    "Major pentatonic",
    "Blues",
    "Hirajoshi",
    "In Sen",
    "Whole tone",
    "Diminished",
    "Chromatic",
    "Hijaz",
    "Hijaz Kar",
    "Hijaz Rast",
    "Bayati",
    "Rast",
    "Saba",
    "Sikah",
    "Quarter-tone",
  ]) {
    expect(scales[required]?.length).toBeGreaterThanOrEqual(5);
  }
  expect(isMicrotonalScale("Hijaz")).toBe(true);
  expect(isMicrotonalScale("Bayati")).toBe(true);
  expect(isMicrotonalScale("Rast")).toBe(true);
  expect(isMicrotonalScale("Phrygian dominant")).toBe(false);
  expect(formatPitch(62)).toBe("D4");
  expect(formatPitch(63.25)).toBe("D♯4+25¢");
  expect(formatPitch(65.75)).toBe("F♯4−25¢");
  expect(formatPitch(63.5)).toBe("E4−50¢");
});

test("rollPitches projects folded and unfolded microtonal scales while retaining used notes", () => {
  const hijazFolded = rollPitches(2, "Hijaz", true, [[0, 64, 1, 0.8]]);
  expect(hijazFolded).toContain(62);
  expect(hijazFolded).toContain(63.25);
  expect(hijazFolded).toContain(65.75);
  expect(hijazFolded).toContain(64);
  expect(hijazFolded).not.toContain(63);
  expect(hijazFolded).not.toContain(66);

  const hijazUnfolded = rollRows(2, "Hijaz", false, []);
  expect(hijazUnfolded).toContain(63);
  expect(hijazUnfolded).toContain(63.25);
  expect(hijazUnfolded).toContain(65.75);
  expect(hijazUnfolded).toContain(66);

  const notes: [number, number, number, number, Record<string, unknown>][] = [
    [0, 62, 2, 0.8, { id: "d4" }],
    [2, 63.25, 2, 0.8, { id: "eb4" }],
  ];
  const pureHijaz = rollPitches(2, "Hijaz", true, notes);
  shiftNotes(notes, 0, -1, "", 16, pureHijaz, 1);
  expect(notes.map((n) => n[1])).toEqual([63.25, 65.75]);
  expect(rowIndex(pureHijaz, 63.25)).toBeGreaterThan(0);
  expect(rowPosition(pureHijaz, 64.5)).toBeGreaterThan(rowPosition(pureHijaz, 65.75));
  expect(rowPosition(pureHijaz, 64.5)).toBeLessThan(rowPosition(pureHijaz, 63.25));
});

test("microtonal Arabic phrases generate, render audio, and round-trip through JSON, text, score, and MIDI", () => {
  const g = bloom();
  g.gen = { ...g.gen, root: 2, scale: "Hijaz" };
  const generated = generate(g.gen, 0, 16, 16);
  expect(generated.length).toBeGreaterThan(0);
  expect(generated.every((n) => inScale(n[1], 2, "Hijaz"))).toBe(true);
  expect(generated.some((n) => !Number.isInteger(n[1]))).toBe(true);

  g.notes[0] = [
    [0, 62, 2, 0.8, { id: "n1" }],
    [2, 63.25, 2, 0.78, { id: "n2" }],
    [4, 65.75, 2, 0.84, { id: "n3", slides: [[1, 1.25]] }],
    [6, 63.5, 2, 0.75, { id: "n4" }],
  ];

  const text = describe(g, "project", "Hijaz Study", null, "A");
  expect(text).toContain("Play D#4+25c at 2");
  expect(text).toContain("Play F#4-25c at 4");
  expect(text).toContain("Play E4-50c at 6");

  const fromText = prepare(bloom(), readDocument(text));
  expect(fromText.g.gen.scale).toBe("Hijaz");
  expect(fromText.g.notes[0].map((n: Note) => n[1])).toEqual([62, 63.25, 65.75, 63.5]);

  const jsonDoc = documentOf(fromText.g, "project", "Hijaz Study", null, "A");
  const fromJson = prepare(bloom(), readDocument(JSON.stringify(jsonDoc)));
  expect(fromJson.g.notes[0].map((n: Note) => n[1])).toEqual([62, 63.25, 65.75, 63.5]);

  const midiBytes = midi(g);
  const imported = readMidi(midiBytes.buffer);
  expect(imported.map((n) => n[1])).toEqual([62, 63.25, 65.75, 63.5]);
  expect(Math.abs(slidePitch(imported[2][1], imported[2][4]?.slides, 1) - 67)).toBeLessThan(0.02);

  const spell = spelling(2, "Hijaz");
  expect(spell.noteName(63.25)).toBe("E♭4+25¢");
  const staff = staffLayout({
    g,
    notes: g.notes[0],
    start: 0,
    end: 16,
    height: 360,
    width: 640,
    step: 36,
    inset: 23,
    clef: "Treble",
    acc: "Key",
    root: 2,
    scale: "Hijaz",
  });
  expect(staff.render(g.notes[0], new Set(), ["#8eebbb"], "#ffd186")).toContain("E♭4+25¢");

  const engine = new Ensemble(48000);
  engine.set({ ...g, bpm: 120, notes: [[[0, 63.25, 4, 0.85]], []] });
  engine.running = true;
  const left = new Float32Array(2048);
  const right = new Float32Array(2048);
  engine.render(left, right);
  expect(engine.parts[0].stacks[0].performance.bus.Pitch.v).toBeCloseTo(63.25, 5);
  expect(left.some((x) => Math.abs(x) > 0.001)).toBe(true);
});
