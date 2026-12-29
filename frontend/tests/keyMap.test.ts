import { describe, expect, test } from "vitest";
import { Publisher } from "../src/audio/updates";
import { Ensemble } from "../src/engine/ensemble";
import type { Note, Session } from "../src/engine/model";
import { blankRack, documentOf, prepare } from "../src/documents/documents";
import { describe as describeRecipe, readDocument } from "../src/documents/recipe";
import {
  addInstrument,
  duplicateInstrument,
  instrumentAt,
  removeInstrument,
} from "../src/library/multiInstrument";
import {
  degreeToPitch,
  formatRoot,
  inferKeyFromNotes,
  keysEqual,
  normalizeKeySpec,
  parseNotePitch,
  parseRoot,
  remapPitch,
  resolveTrackSourceKey,
  SCALE_NAMES,
  snapPitchToScale,
} from "../src/sequencing/keyMap";
import { bloom } from "./fixtures/presets";

function melody(pitches: number[], step = 2, vel = 0.85): Note[] {
  return pitches.map((p, i) => [i * step, p, step, vel]);
}

describe("parseRoot, formatRoot, normalizeKeySpec, keysEqual", () => {
  test("parses integers, ASCII/Unicode accidentals, case variations, and enharmonics", () => {
    expect(parseRoot(0)).toBe(0);
    expect(parseRoot(11)).toBe(11);
    expect(parseRoot("C")).toBe(0);
    expect(parseRoot("c#")).toBe(1);
    expect(parseRoot("Db")).toBe(1);
    expect(parseRoot("F♯")).toBe(6);
    expect(parseRoot("B♭")).toBe(10);
    expect(parseRoot("Cb")).toBe(11);
    expect(parseRoot("B#")).toBe(0);
    expect(parseRoot("E#")).toBe(5);
    expect(parseRoot("Fb")).toBe(4);
    expect(formatRoot(0)).toBe("C");
    expect(formatRoot(1)).toBe("C#");
    expect(formatRoot(6)).toBe("F#");
    expect(formatRoot(10)).toBe("A#");
    expect(formatRoot(11)).toBe("B");
  });

  test("rejects invalid roots and unknown scales", () => {
    for (const bad of [-1, 12, 1.5, Number.NaN, "", "H", "C##", "2"]) {
      expect(() => parseRoot(bad as number | string)).toThrow();
    }
    expect(() => formatRoot(-1)).toThrow();
    expect(() => formatRoot(12)).toThrow();
    expect(SCALE_NAMES).toHaveLength(27);
    for (const scale of SCALE_NAMES) {
      expect(normalizeKeySpec({ root: "D", scale })).toEqual({ root: 2, scale });
    }
    expect(() => normalizeKeySpec({ root: "D", scale: "minor" })).toThrow(/Unknown scale/);
    expect(() => normalizeKeySpec({ root: "D", scale: "MadeUp" })).toThrow(/Unknown scale/);
    expect(keysEqual({ root: 2, scale: "Minor" }, { root: 2, scale: "Minor" })).toBe(true);
    expect(keysEqual({ root: 2, scale: "Minor" }, { root: 2, scale: "Major" })).toBe(false);
    expect(keysEqual(null, undefined)).toBe(true);
    expect(keysEqual({ root: 0, scale: "Major" }, null)).toBe(false);
  });
});

describe("parseNotePitch, degreeToPitch, snapPitchToScale", () => {
  test("parses MIDI numbers, note names, accidentals, and microtonal cents", () => {
    expect(parseNotePitch(60)).toBe(60);
    expect(parseNotePitch(63.25)).toBe(63.25);
    expect(parseNotePitch("60")).toBe(60);
    expect(parseNotePitch("C4")).toBe(60);
    expect(parseNotePitch("F#3")).toBe(54);
    expect(parseNotePitch("F♯3")).toBe(54);
    expect(parseNotePitch("Bb5")).toBe(82);
    expect(parseNotePitch("B♭5")).toBe(82);
    expect(parseNotePitch("E4-50c")).toBe(63.5);
    expect(parseNotePitch("D#4+25c")).toBe(63.25);
    expect(() => parseNotePitch(-1)).toThrow();
    expect(() => parseNotePitch(128)).toThrow();
    expect(() => parseNotePitch("H4")).toThrow();
    expect(() => parseNotePitch("C10")).toThrow();
  });

  test("maps 0-based scale degrees including negative, multi-octave, and microtonal", () => {
    const cMaj = { root: 0, scale: "Major" };
    expect(degreeToPitch(0, cMaj, 4)).toBe(60);
    expect(degreeToPitch(2, cMaj, 4)).toBe(64);
    expect(degreeToPitch(4, cMaj, 4)).toBe(67);
    expect(degreeToPitch(7, cMaj, 4)).toBe(72);
    expect(degreeToPitch(-1, cMaj, 4)).toBe(59);
    expect(degreeToPitch(-7, cMaj, 4)).toBe(48);

    const dHijaz = { root: 2, scale: "Hijaz" };
    expect(degreeToPitch(0, dHijaz, 4)).toBe(62);
    expect(degreeToPitch(1, dHijaz, 4)).toBe(63.25);
    expect(degreeToPitch(2, dHijaz, 4)).toBe(65.75);

    const dBayati = { root: 2, scale: "Bayati" };
    expect(degreeToPitch(1, dBayati, 4)).toBe(63.5);
    expect(degreeToPitch(0, cMaj, 9)).toBe(120);
    expect(degreeToPitch(7, cMaj, 9)).toBe(127);

    expect(() => degreeToPitch(1.5, cMaj, 4)).toThrow();
    expect(() => degreeToPitch(0, cMaj, 10)).toThrow();
  });

  test("snaps pitches to exact steps, lower ties, octave boundaries, and microtonal scales", () => {
    const cMaj = { root: 0, scale: "Major" };
    expect(snapPitchToScale(60, cMaj)).toBe(60);
    expect(snapPitchToScale(61, cMaj)).toBe(60); // tie between C4 (60) and D4 (62) -> lower
    expect(snapPitchToScale(71.6, cMaj)).toBe(72); // crosses octave boundary to C5

    const dHijaz = { root: 2, scale: "Hijaz" };
    expect(snapPitchToScale(63, dHijaz)).toBe(63.25);
    expect(snapPitchToScale(66, dHijaz)).toBe(65.75);
  });
});

describe("remapPitch", () => {
  test("remaps 7-note modes by degree and preserves microtonal targets", () => {
    const cMaj = { root: 0, scale: "Major" };
    const cMin = { root: 0, scale: "Minor" };
    const dMin = { root: 2, scale: "Minor" };
    const dPhryg = { root: 2, scale: "Phrygian" };
    const cLyd = { root: 0, scale: "Lydian" };
    const dHijaz = { root: 2, scale: "Hijaz" };

    expect([60, 62, 64, 65, 67, 69, 71].map((p) => remapPitch(p, cMaj, cMin))).toEqual([
      60, 62, 63, 65, 67, 68, 70,
    ]);
    expect(remapPitch(64, dMin, dPhryg)).toBe(63); // E4 (2nd of D minor) -> Eb4 (b2 of D Phrygian)
    expect(remapPitch(65, cMaj, cLyd)).toBe(66); // F4 (4th of C Major) -> F#4 (#4 of C Lydian)
    expect(remapPitch(64, dMin, dHijaz)).toBe(63.25); // 2nd degree -> Hijaz 1.25
    expect(remapPitch(65, dMin, dHijaz)).toBe(65.75); // 3rd degree -> Hijaz 3.75
    expect(remapPitch(60, cMaj, cMaj)).toBe(60);
  });

  test("uses shortest root delta, preserves accidentals, handles cardinality & nearest mode", () => {
    const cMaj = { root: 0, scale: "Major" };
    const bMaj = { root: 11, scale: "Major" };
    expect(remapPitch(60, cMaj, bMaj)).toBe(59); // C4 -> B3 (-1 semitone, no +11 jump)
    expect(remapPitch(59, bMaj, cMaj)).toBe(60); // B3 -> C4 (+1 semitone)

    // Chromatic accidental Eb (63 = D + 1) in C Major -> D Major becomes F4 (65 = E + 1).
    const dMaj = { root: 2, scale: "Major" };
    expect(remapPitch(63, cMaj, dMaj)).toBe(65);

    // 7-note Major -> 5-note Pentatonic (proportional degree mapping).
    const cPent = { root: 0, scale: "Pentatonic" };
    expect(remapPitch(60, cMaj, cPent)).toBe(60);
    expect(remapPitch(67, cMaj, cPent)).toBe(65);

    // Chromatic -> Dorian snaps cleanly into Dorian.
    const cChrom = { root: 0, scale: "Chromatic" };
    const cDor = { root: 0, scale: "Dorian" };
    expect(remapPitch(61, cChrom, cDor)).toBe(60);
    expect(remapPitch(69, cChrom, cDor)).toBe(69);

    // Remapping into Chromatic or Quarter-tone preserves intervals without distortion.
    const dChrom = { root: 2, scale: "Chromatic" };
    const dQt = { root: 2, scale: "Quarter-tone" };
    expect([60, 64, 67].map((p) => remapPitch(p, cMaj, dChrom))).toEqual([62, 66, 69]);
    expect([60, 64, 67].map((p) => remapPitch(p, cMaj, dQt))).toEqual([62, 66, 69]);
    expect(remapPitch(63.5, { root: 2, scale: "Bayati" }, dQt)).toBe(63.5);
    expect(remapPitch(63.25, { root: 2, scale: "Hijaz" }, dQt)).toBe(63);

    // Nearest mode shifts by shortest root delta and snaps to target scale.
    expect(remapPitch(64, cMaj, { root: 0, scale: "Minor" }, "nearest")).toBe(63);
    expect(remapPitch(60, cMaj, bMaj, "nearest")).toBe(59);
  });
});

describe("inferKeyFromNotes and resolveTrackSourceKey", () => {
  test("infers C Major, D Minor, F# Minor, and handles empty fallback", () => {
    const cMajNotes = melody([60, 64, 67, 72, 65, 64, 62, 67, 60]);
    expect(inferKeyFromNotes(cMajNotes)).toEqual({ root: 0, scale: "Major" });

    const dMinNotes = melody([50, 53, 57, 58, 57, 55, 53, 52, 50]);
    expect(inferKeyFromNotes(dMinNotes)).toEqual({ root: 2, scale: "Minor" });

    const fsMinNotes = melody([54, 57, 61, 62, 61, 59, 57, 56, 54]);
    expect(inferKeyFromNotes(fsMinNotes)).toEqual({ root: 6, scale: "Minor" });

    expect(inferKeyFromNotes([])).toEqual({ root: 0, scale: "Minor" });
    expect(inferKeyFromNotes([], { root: 9, scale: "Dorian" })).toEqual({
      root: 9,
      scale: "Dorian",
    });

    // Simultaneous chord notes in different array orders produce the exact same inferred key.
    const chordAsc: Note[] = [
      [0, 57, 4, 0.8],
      [0, 60, 4, 0.8],
      [0, 64, 4, 0.8],
    ];
    const chordDesc: Note[] = [
      [0, 64, 4, 0.8],
      [0, 60, 4, 0.8],
      [0, 57, 4, 0.8],
    ];
    expect(inferKeyFromNotes(chordAsc)).toEqual(inferKeyFromNotes(chordDesc));
  });

  test("resolves source key in priority order: track.key > track.gen > inferred notes", () => {
    const cMajNotes = melody([60, 64, 67, 72, 60]);
    expect(
      resolveTrackSourceKey({
        key: { root: 2, scale: "Phrygian" },
        gen: { root: 7, scale: "Lydian" },
        notes: [cMajNotes, []],
      })
    ).toEqual({ root: 2, scale: "Phrygian" });
    expect(
      resolveTrackSourceKey({
        gen: { root: 7, scale: "Lydian" },
        notes: [cMajNotes, []],
      })
    ).toEqual({ root: 7, scale: "Lydian" });
    expect(resolveTrackSourceKey({ notes: [cMajNotes, []] })).toEqual({
      root: 0,
      scale: "Major",
    });
  });
});

describe(".vf Key metadata round-trip", () => {
  test("round-trips Key D Minor and Key F# Harmonic minor across project, sketch, and notes", () => {
    const g = bloom();
    g.key = { root: 2, scale: "Minor" };
    addInstrument(g);
    const layer = instrumentAt(g, 1);
    layer.key = { root: 6, scale: "Harmonic minor" };
    layer.notes[0] = [[0, 66, 4, 0.8]];
    delete layer.patterns;

    for (const kind of ["project", "sketch", "notes"] as const) {
      const text = describeRecipe(g, kind, "Key Test");
      expect(text).toContain("Key D Minor");
      if (kind !== "notes") expect(text).toContain("Key F# Harmonic minor");
      const doc = readDocument(text);
      const staged = prepare(bloom(), doc, null, "A").g;
      expect(staged.key).toEqual({ root: 2, scale: "Minor" });
      if (kind !== "notes") {
        expect(instrumentAt(staged, 1).key).toEqual({ root: 6, scale: "Harmonic minor" });
        expect(describeRecipe(staged, kind, "Key Test")).toBe(text);
      } else {
        const reserialized = describeRecipe(staged, kind, "Key Test");
        expect(reserialized).toContain("Key D Minor");
        const stagedAgain = prepare(bloom(), readDocument(reserialized), null, "A").g;
        expect(describeRecipe(stagedAgain, kind, "Key Test")).toBe(reserialized);
      }
    }
  });

  test("omits Key when absent and rejects invalid Key lines", () => {
    const g = bloom();
    expect(g.key).toBeUndefined();
    const text = describeRecipe(g, "sketch", "No Key");
    expect(text).not.toContain("\nKey ");
    const doc = readDocument(text);
    const staged = prepare(bloom(), doc, null, "A").g;
    expect(staged.key).toBeUndefined();
    expect(describeRecipe(staged, "sketch", "No Key")).toBe(text);

    const badText =
      'Voltaflora notes 1 "Bad"\nBars 1\nMeter 4/4\nKey D MadeUp\nPlay D4 at 0 for 4\n';
    expect(() => readDocument(badText)).toThrow(/Unknown scale/);

    const drumsKey =
      'Voltaflora drums 1 "Bad Drums"\nBars 1\nMeter 4/4\nKey D Minor\nPad 1 plays kick on 1/16\n';
    expect(() => readDocument(drumsKey)).toThrow(/Unknown music command/);

    const patchKey = 'Voltaflora patch 1 "Bad Patch"\nKey D Minor\nAdd osc\n';
    expect(() => readDocument(patchKey)).toThrow(/Unknown patch command/);

    // Extra properties on a JSON key object are rejected during validation.
    const jsonDoc = documentOf(g, "notes", "Extra Key Field") as {
      notes: Record<string, unknown>;
    };
    jsonDoc.notes.key = { root: 2, scale: "Minor", extra: true };
    expect(() => prepare(bloom(), jsonDoc, null, "A")).toThrow(/Invalid key/);
  });
});

describe("multi-instrument track key lifecycle", () => {
  test("round-trips standalone Instrument 2 notes and preserves key across duplicate/remove/sketch swap", () => {
    const g = bloom();
    g.key = { root: 2, scale: "Minor" };
    addInstrument(g);
    const inst2 = instrumentAt(g, 1);
    inst2.key = { root: 6, scale: "Harmonic minor" };
    inst2.notes[0] = [[0, 66, 4, 0.8]];
    delete inst2.patterns;

    // Standalone Instrument 2 notes export & import.
    const inst2Text = describeRecipe(g, "notes", "Inst 2 Notes", null, "A", 1);
    expect(inst2Text).toContain("Key F# Harmonic minor");
    const target = bloom();
    addInstrument(target);
    const loaded = prepare(target, readDocument(inst2Text), null, "A", null, 1).g;
    expect(loaded.key).toBeUndefined();
    expect(instrumentAt(loaded, 1).key).toEqual({ root: 6, scale: "Harmonic minor" });

    // duplicateInstrument copies key cleanly (detached from source).
    const dupIdx = duplicateInstrument(g, 1);
    expect(instrumentAt(g, dupIdx).key).toEqual({ root: 6, scale: "Harmonic minor" });
    expect(instrumentAt(g, dupIdx).key).not.toBe(inst2.key);

    // removeInstrument shifts surviving keys down intact.
    removeInstrument(g, 0);
    expect(g.key).toEqual({ root: 6, scale: "Harmonic minor" });
    expect(instrumentAt(g, 1).key).toEqual({ root: 6, scale: "Harmonic minor" });

    // Loading a 1-track sketch over a 2-track session clears stale key on resting layers.
    const oneTrackSketch = readDocument(describeRecipe(bloom(), "sketch", "Single Track"));
    const swapped = prepare(g, oneTrackSketch, null, "A").g;
    expect(swapped.key).toBeUndefined();
    expect(instrumentAt(swapped, 1).key).toBeUndefined();
  });

  test("Publisher.send and console-split Ensemble preserve Phrase (gen) fallback sourceKey", () => {
    const g = prepare(
      blankRack(),
      readDocument(
        [
          'Voltaflora project 1 "Phrase Key"',
          'Patch "Voice"',
          "Add osc",
          "Add env",
          "Add vca",
          "Connect note.Pitch to osc.Pitch",
          "Connect note.Gate to env.Gate",
          "Connect osc.Out to vca.In",
          "Connect env.Env to vca.CV",
          "Connect vca.Out to instrument",
          'Sketch "Phrase"',
          "Bars 1",
          'Phrase {"root":2,"scale":"Dorian","density":80}',
        ].join("\n")
      )
    ).g;
    g.notes[0] = [];
    const sent: Array<{ g?: Session }> = [];
    const work = {
      context: { sampleRate: 12000 },
      port: { postMessage: (msg: { g?: Session }) => sent.push(msg) },
    };
    new Publisher().send(work, g);
    expect(sent[0].g?.gen).toEqual({ root: 2, scale: "Dorian" });

    const engine = new Ensemble(12000);
    engine.set(sent[0].g!);
    expect(engine.console).not.toBeNull();
    expect(engine.parts[0].events.sourceKey).toEqual({ root: 2, scale: "Dorian" });
    expect(engine.parts[0].events.sourceKey).toEqual(resolveTrackSourceKey(g));
  });
});
