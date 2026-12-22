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
  findSlurTarget,
  noteContourSvg,
  slurArcsSvg,
  slurPreviewArcSvg,
} from "../src/views/pianoContours";
import {
  chordStrumLinesSvg,
  sculptNoteGate,
  sculptOverlaySvg,
  sculptTrillTarget,
  sculptVibratoCrest,
} from "../src/views/pianoSculpt";
import { timeline } from "../src/engine/events";
import { midi } from "../src/sequencing/midi";
import {
  applyPhraseRamp,
  classifyDynamicsShape,
  insertDynamicsPin,
  noteVelocityAt,
  sculptDynamicsEnd,
  toggleShapedAccent,
  validDynamics,
} from "../src/sequencing/dynamics";
import { dynamicsLaneSvg, phraseRampSvg } from "../src/views/pianoDynamics";
import { expressionBar } from "../src/views/views";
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
  expect(overlay).toContain('data-sculpt="trill-start"');
  expect(overlay).toContain('data-sculpt="vib-start"');
  expect(overlay).toContain('data-sculpt="slur-dot"');
  expect(overlay).toContain('data-sculpt="gate-tick"');
  expect(overlay).toContain("prPinHit");

  const nSculpt: Note = [0, 60, 4, 0.85, { vibrato: [0.6, 5, 0.35], trill: [2, 6, 0.2] }];
  expect(sculptVibratoCrest(nSculpt, 100, 76, 24, 5, 20, 0.35)).toEqual([1.2, 6, 0.35]);
  expect(sculptVibratoCrest(nSculpt, 100, 100, 0, 5, 20, 0.35)).toBeNull();
  // Crossing zero and dragging back up preserves original onset (0.35), never resets to midway
  expect(sculptVibratoCrest(nSculpt, 100, 84, 0, 5, 20, 0.35)).toEqual([0.8, 5, 0.35]);
  expect(sculptTrillTarget(nSculpt, 63, 36, 6, 0.2)).toEqual([3, 8, 0.2]);
  expect(sculptTrillTarget(nSculpt, 60, 0, 6, 0.2)).toBeNull();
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

test("shaped velocity contours support crescendo, decrescendo, swell, shaped accent, and phrase ramps", () => {
  expect(validDynamics([[1, 0.9]])).toBe(true);
  expect(
    validDynamics([
      [0.45, 0.95],
      [1, 0.3],
    ])
  ).toBe(true);
  expect(validDynamics([])).toBe(false);
  expect(validDynamics([[0, 0.5]])).toBe(false);

  const note: Note = [0, 60, 4, 0.35, { id: "d1" }];
  sculptDynamicsEnd(note, 0.95);
  expect(noteVelocityAt(note[3], note[4], 0)).toBeCloseTo(0.35, 3);
  expect(noteVelocityAt(note[3], note[4], 0.5)).toBeCloseTo(0.65, 3);
  expect(noteVelocityAt(note[3], note[4], 1)).toBeCloseTo(0.95, 3);
  expect(classifyDynamicsShape(note[3], note[4]?.dynamics as [number, number][]).label).toBe(
    "Crescendo"
  );

  sculptDynamicsEnd(note, 0.15);
  expect(classifyDynamicsShape(note[3], note[4]?.dynamics as [number, number][]).label).toBe(
    "Decrescendo"
  );

  insertDynamicsPin(note, 0.5, 0.96);
  expect(classifyDynamicsShape(note[3], note[4]?.dynamics as [number, number][]).label).toBe(
    "Swell"
  );

  const accNote: Note = [4, 64, 4, 0.6, { id: "d2" }];
  expect(toggleShapedAccent(accNote)).toBe(true);
  expect(accNote[4]?.accent).toBe(true);
  expect(noteVelocityAt(accNote[3], accNote[4], 0)).toBeGreaterThan(0.85);
  expect(noteVelocityAt(accNote[3], accNote[4], 0.5)).toBeLessThan(0.7);
  expect(
    classifyDynamicsShape(accNote[3], accNote[4]?.dynamics as [number, number][], true).label
  ).toBe("Accent");
  expect(toggleShapedAccent(accNote)).toBe(false);
  expect(accNote[4]?.dynamics).toBeUndefined();

  const phrase: Note[] = identity([
    [0, 60, 4, 0.5],
    [4, 62, 4, 0.5],
    [8, 64, 4, 0.5],
  ]);
  expect(applyPhraseRamp(phrase, 0, 0.2, 12, 0.95)).toBe(3);
  expect(phrase[0][3]).toBeCloseTo(0.2, 2);
  expect(phrase[2][4]?.dynamics).toEqual([[1, 0.95]]);
});

test("continuous note.Velocity and note.Volume stream live, patch cleanly, and render shaped velocity SVG", () => {
  const song = bloom();
  song.bpm = 120;
  song.bars = 1;
  song.clip = true;
  song.notes = [identity([[0, 60, 8, 0.2, { dynamics: [[1, 0.95]] }]]), []];

  // Standard uncustomized notes render clean onset stems (no shaded curtain); shaped notes unfold into ribbons
  const flatNote: Note = [8, 64, 4, 0.72, { id: "flat1" }];
  const svg = dynamicsLaneSvg(
    [...song.notes[0], flatNote],
    new Set(),
    ["#8eebbb"],
    0,
    16,
    40,
    640,
    84
  );
  expect(svg).toContain('class="prDynSvg"');
  expect(svg).toContain('data-dyn="stem"');
  expect(svg).toContain('data-dyn="pull"');
  expect(svg).toContain('data-dyn="accent"');
  expect(svg).toContain('data-dyn="start"');
  expect(svg).toContain('data-dyn="end"');
  expect(svg).toContain('data-dyn="bend"');
  expect(phraseRampSvg(0, 70, 200, 12, 640, 84)).toContain("prDynRampLine");

  const bar = expressionBar(song, false, null, "pad1", "");
  expect(bar).toContain('data-port="note.Volume"');

  const markup = rollMarkup({
    g: song,
    config: defaults,
    snap: "1/16",
    sel: song.notes[0],
    mode: 0,
    voice: 1,
    visible: song.notes[0],
  });
  expect(markup).not.toContain('data-pr="velvol"');
  expect(markup).toContain('data-cmd="art:Vibrato"');
  expect(markup).toContain('data-cmd="art:Trill"');

  // Agent text round-trip + MIDI CC 11 export
  const text = describeDoc(song, "notes");
  expect(text).toContain('"dynamics":[[1,0.95]]');
  const parsed = prepare(bloom(), readDocument(text)).g;
  expect(parsed.notes[0][0][4].dynamics).toEqual([[1, 0.95]]);
  const bytes = midi(song);
  expect(bytes.length).toBeGreaterThan(40);

  // Live Ensemble streams rising note.Velocity and note.Volume across the crescendo
  const engine = new Ensemble(24000);
  engine.set(song);
  engine.running = true;
  const vols: number[] = [];
  const l = new Float32Array(256);
  const r = new Float32Array(256);
  for (let i = 0; i < 75; i++) {
    engine.render(l, r);
    const bus = engine.parts[0].stacks[0].performance.bus;
    expect(bus.Volume.v).toBeCloseTo(bus.Velocity.v, 5);
    vols.push(bus.Volume.v);
  }
  expect(vols[vols.length - 1] - vols[0]).toBeGreaterThan(0.5);
});
