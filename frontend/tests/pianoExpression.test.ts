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
import { noteContourSvg, slurArcsSvg } from "../src/views/pianoContours";
import {
  chordStrumLinesSvg,
  findSlurTarget,
  sculptNoteGate,
  sculptOverlaySvg,
  sculptTrillTarget,
  sculptVibratoCrest,
  slurPreviewArcSvg,
} from "../src/views/pianoSculpt";
import { timeline } from "../src/engine/events";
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

  // Non-destructive Strum keeps chord notes lined up at t = 0 while storing micro-timing offsets in n[4].strum
  const chord: Array<[number, number, number, number, Record<string, unknown>]> = [
    [0, 60, 4, 0.8, { id: "a" }],
    [0, 64, 4, 0.8, { id: "b" }],
    [0, 67, 4, 0.8, { id: "c" }],
  ];
  applyStrum(chord, false, 0.5); // Upward: C at 0, E at +0.25, G at +0.5
  expect(chord.map((n) => n[0])).toEqual([0, 0, 0]);
  expect(chord[0][4].strum).toBeUndefined();
  expect(chord[1][4].strum).toBeCloseTo(0.25, 4);
  expect(chord[2][4].strum).toBeCloseTo(0.5, 4);

  // Events timeline honors n[4].strum while keeping chord release aligned
  const scheduled = timeline(chord, 16, 4800, "score", null);
  expect(scheduled[0].start).toBe(0);
  expect(scheduled[1].start).toBeGreaterThan(scheduled[0].start);
  expect(scheduled[2].start).toBeGreaterThan(scheduled[1].start);
  expect(scheduled[0].end).toBe(scheduled[2].end);

  applyStrum(chord, true, 0.5); // Downward: G at 0, E at +0.25, C at +0.5
  expect(chord.map((n) => n[0])).toEqual([0, 0, 0]);
  expect(chord[2][4].strum).toBeUndefined();
  expect(chord[1][4].strum).toBeCloseTo(0.25, 4);
  expect(chord[0][4].strum).toBeCloseTo(0.5, 4);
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

  const previewArc = slurPreviewArcSvg(20, 40, 180, 60, true, 640, 400);
  expect(previewArc).toContain("prSlurPreview snapped");

  const target = findSlurTarget(
    [n1, n2, n3],
    n1,
    170,
    (rows.indexOf(64) + 0.5) * 20,
    rows,
    20,
    0,
    40
  );
  expect(target).toBe(n2);

  const chord: Note[] = identity([
    [0, 60, 4, 0.8, { strum: 0.2 }],
    [0, 64, 4, 0.8, { strum: 0.1 }],
    [0, 67, 4, 0.8],
  ]);
  // Dashed nearly-vertical chord strum line renders slanted across grid-aligned chord notes
  const strumSvg = chordStrumLinesSvg(chord, new Set(), rows, 20, 40, 0, 640, rows.length * 20);
  expect(strumSvg).toContain("prChordLine strummed");
  expect(strumSvg).toContain("prStrumDash");
  expect(strumSvg).toContain('data-sculpt="strum"');

  const html = rollMarkup({
    g: song,
    config: defaults,
    snap: "1/16",
    sel: [n1],
    mode: 0,
    voice: 1,
    visible: [n1, n2, n3],
  });
  // Toolbar stays clean with only the 4 essential tools — Vibrato/Trill/Strum live directly on the roll
  expect(html).not.toContain('data-pr="Vibrato"');
  expect(html).not.toContain('data-pr="Trill"');
  expect(html).not.toContain('data-pr="Strum"');
  expect(html).toContain('class="prHandles"');
  expect(html).toContain('class="prMarks"');
  expect(html).not.toContain("scoreDesk");
});

test("on-geometry sculpting overlay and math preserve onset while shaping wave pins and gate", () => {
  const song = bloom();
  const rows = rollPitches(0, "Minor", false, song.notes[0]);
  const n1: Note = [0, 60, 4, 0.85, { id: "n1", slur: true, to: "n2", vibrato: [0.8, 6, 0.1] }];
  const n2: Note = [4, 64, 4, 0.85, { id: "n2", trill: [2, 8, 0], accent: true }];

  const overlay = sculptOverlaySvg(
    [n1, n2],
    new Set(["n1"]),
    rows,
    20,
    40,
    0,
    16,
    640,
    rows.length * 20
  );
  expect(overlay).not.toContain("prNoteBar");
  expect(overlay).toContain('data-sculpt="vib-onset"');
  expect(overlay).toContain('data-sculpt="vib-crest"');
  expect(overlay).toContain('data-sculpt="trill-onset"');
  expect(overlay).toContain('data-sculpt="trill-target"');
  expect(overlay).toContain('data-sculpt="slur-dot"');
  expect(overlay).toContain('data-sculpt="gate-tick"');

  const nSculpt: Note = [0, 60, 4, 0.85, { vibrato: [0.6, 5, 0.35], trill: [2, 6, 0.2] }];
  expect(sculptVibratoCrest(nSculpt, 100, 76, 24, 5, 20)).toEqual([1.2, 6, 0.35]);
  expect(sculptVibratoCrest(nSculpt, 100, 100, 0, 5, 20)).toBeNull();
  expect(sculptTrillTarget(nSculpt, 63, 36, 6)).toEqual([3, 8, 0.2]);
  expect(sculptTrillTarget(nSculpt, 60, 0, 6)).toBeNull();
  expect(sculptNoteGate(nSculpt, 0.42)).toEqual({ gate: 0.42, staccato: true });
  expect(sculptNoteGate(nSculpt, 0.96)).toEqual({ gate: 1, staccato: false });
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
