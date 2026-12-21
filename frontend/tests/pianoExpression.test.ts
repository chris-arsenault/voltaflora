import { expect, test } from "vitest";
import { Ensemble } from "../src/engine/ensemble";
import { prepare } from "../src/documents/documents";
import { describe as describeDoc, readDocument } from "../src/documents/recipe";
import { defaults, identity } from "../src/sequencing/music";
import {
  applyStrum,
  drawTrill,
  drawVibrato,
  notePitchAt,
  trillOffset,
  validTrill,
  validVibrato,
  vibratoOffset,
} from "../src/sequencing/slides";
import {
  findStrumChord,
  noteContourSvg,
  slurArcsSvg,
  strumGuideSvg,
} from "../src/views/pianoContours";
import { rollMarkup, rollPitches } from "../src/views/pianoRoll";
import { bloom } from "./fixtures/presets";
import type { Note } from "../src/engine/model";

test("vibrato and trill validation and composite pitch evaluation work with slides", () => {
  expect(validVibrato([0.5, 6, 0.2])).toBe(true);
  expect(validVibrato([0, 6, 0])).toBe(false);
  expect(validVibrato([5, 6, 0])).toBe(false);
  expect(validVibrato([0.5, 6, 1])).toBe(false);

  expect(validTrill([2, 8, 0])).toBe(true);
  expect(validTrill([-1, 4, 0.25])).toBe(true);
  expect(validTrill([0, 4, 0])).toBe(false);
  expect(validTrill([2, 1, 0])).toBe(false);
  expect(validTrill([2, 4.5, 0])).toBe(false);

  // Vibrato stays flat before startU and oscillates after bloom
  expect(vibratoOffset([1, 5, 0.4], 0.2, 1)).toBe(0);
  expect(Math.abs(vibratoOffset([1, 5, 0], 0.55, 1))).toBeGreaterThan(0.5);

  // Trill alternates between 0 and intervalSt
  expect(trillOffset([2, 4, 0], 0.1)).toBeCloseTo(0, 5);
  expect(trillOffset([2, 4, 0], 0.35)).toBeCloseTo(2, 5);
  expect(trillOffset([2, 4, 0], 0.6)).toBeCloseTo(0, 5);
  expect(trillOffset([2, 4, 0], 0.85)).toBeCloseTo(2, 5);

  // Composite pitch combines slide + trill + vibrato cleanly
  const mark = {
    slides: [[1, 4]],
    trill: [2, 4, 0] as [number, number, number],
  };
  expect(notePitchAt(60, mark, 0.35, 1)).toBeCloseTo(60 + 1.4 + 2, 3);
});

test("drawn Vibrato, Trill, and Strum helpers produce exact note data and aligned chord releases", () => {
  const note: [number, number, number, number, Record<string, unknown>] = [0, 60, 4, 0.8, {}];
  const vib = drawVibrato(note, 0.3, -20, 28, 20);
  expect(vib).toEqual([1, 6.5, 0.3]);
  expect(note[4].vibrato).toEqual([1, 6.5, 0.3]);

  // Clicking near left edge (<12%) snaps startU to 0
  const vib0 = drawVibrato(note, 0.05, -10, 0, 20);
  expect(vib0[2]).toBe(0);

  const tri = drawTrill(note, 62, 0.25, 36, 2);
  expect(tri).toEqual([2, 8, 0.25]);
  expect(note[4].trill).toEqual([2, 8, 0.25]);

  // Strum fans a C-E-G triad downward and upward while preserving chord end at t = 4
  const chord: Array<[number, number, number, number, Record<string, unknown>]> = [
    [0, 60, 4, 0.8, { id: "a" }],
    [0, 64, 4, 0.8, { id: "b" }],
    [0, 67, 4, 0.8, { id: "c" }],
  ];
  const before: Array<[number, number, number]> = chord.map((n) => [n[0], n[1], n[2]]);
  applyStrum(chord, before, false, 0.5, 16); // Upward: C first, E middle, G last
  expect(chord[0][0]).toBe(0);
  expect(chord[1][0]).toBeCloseTo(0.25, 4);
  expect(chord[2][0]).toBeCloseTo(0.5, 4);
  expect(chord[2][0] + chord[2][2]).toBeCloseTo(4, 4);

  applyStrum(chord, before, true, 0.5, 16); // Downward: G first, E middle, C last
  expect(chord[2][0]).toBe(0);
  expect(chord[1][0]).toBeCloseTo(0.25, 4);
  expect(chord[0][0]).toBeCloseTo(0.5, 4);
});

test("drawn-on-canvas SVG contours, slur arcs, strum overlay, and piano roll markup render cleanly", () => {
  const song = bloom();
  const rows = rollPitches(0, "Minor", false, song.notes[0]);
  const n1: Note = [0, 60, 4, 0.85, { id: "n1", slur: true, to: "n2", vibrato: [0.8, 6, 0.1] }];
  const n2: Note = [4, 64, 4, 0.85, { id: "n2", trill: [2, 8, 0], accent: true }];
  const n3: Note = [8, 67, 2, 0.8, { id: "n3", staccato: true }];

  const vibSvg = noteContourSvg(n1, 160, 20, 40, 120, rows);
  expect(vibSvg).toContain("prWaveCurve");
  expect(vibSvg).toContain("prWave");

  const trillSvg = noteContourSvg(n2, 160, 20, 40, 120, rows);
  expect(trillSvg).toContain("prWaveCurve");

  const arcs = slurArcsSvg([n1, n2, n3], rows, 20, 40, 0, 640, rows.length * 20);
  expect(arcs).toContain("prSlurArc");

  const guide = strumGuideSvg(10, 20, 40, 120, 640, 400);
  expect(guide).toContain("prStrumOverlay");

  const chord: Note[] = identity([
    [0, 60, 4, 0.8],
    [0, 64, 4, 0.8],
    [0, 67, 4, 0.8],
  ]);
  const hitIdx = findStrumChord(chord, new Set(), 0, 0, rows.length * 20, rows, 20, 1);
  expect(hitIdx).toHaveLength(3);

  const html = rollMarkup({
    g: song,
    config: defaults,
    snap: "1/16",
    sel: [n1],
    mode: 0,
    voice: 1,
    visible: [n1, n2, n3],
  });
  expect(html).toContain('data-pr="Vibrato"');
  expect(html).toContain('data-pr="Trill"');
  expect(html).toContain('data-pr="Strum"');
  expect(html).toContain('class="prMarks"');
  expect(html).not.toContain("scoreDesk");
});

test("Ensemble engine modulates live note.Pitch for vibrato and trill and round-trips agent text", () => {
  const song = bloom();
  song.bpm = 120;
  song.bars = 1;
  song.clip = true;
  song.notes = [
    identity([
      [0, 60, 8, 0.85, { vibrato: [1.5, 6, 0], accent: true }],
      [8, 64, 8, 0.85, { trill: [2, 8, 0], staccato: true }],
    ]),
    [],
  ];

  // Agent text round-trip preserves vibrato & trill
  const text = describeDoc(song, "notes");
  expect(text).toContain('"vibrato":[1.5,6,0]');
  expect(text).toContain('"trill":[2,8,0]');
  const parsed = prepare(bloom(), readDocument(text)).g;
  expect(parsed.notes[0][0][4].vibrato).toEqual([1.5, 6, 0]);
  expect(parsed.notes[0][1][4].trill).toEqual([2, 8, 0]);

  // Live audio engine sweeps note.Pitch across the vibrato note
  const engine = new Ensemble(24000);
  engine.set(song);
  engine.running = true;
  const pitches: number[] = [];
  const l = new Float32Array(256);
  const r = new Float32Array(256);
  for (let i = 0; i < 40; i++) {
    engine.render(l, r);
    pitches.push(engine.parts[0].stacks[0].performance.bus.Pitch.v);
  }
  const minP = Math.min(...pitches);
  const maxP = Math.max(...pitches);
  expect(maxP - minP).toBeGreaterThan(1.5);
});
