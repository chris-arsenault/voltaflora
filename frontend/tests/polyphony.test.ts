import { expect, test } from "vitest";
import type { RackCommand, RackConnection } from "../src/audio/protocol";
import { Publisher, apply } from "../src/audio/updates";
import { prepare } from "../src/documents/documents";
import { readDocument } from "../src/documents/recipe";
import { starterSession } from "../src/editor/starter";
import { Ensemble } from "../src/engine/ensemble";
import {
  formatVoiceLabel,
  maxSimultaneousNotes,
  readDocVoiceCount,
  withDocVoiceCount,
} from "../src/library/polyphony";
import { pianoVoicesControl } from "../src/views/pianoRoll";

const MONO_PATCH = [
  'Voltaflora patch 1 "Mono Lead"',
  "Voices 1",
  "Add osc",
  "Add env",
  "Add vca",
  "Connect note.Pitch to osc.Pitch",
  "Connect note.Gate to env.Gate",
  "Connect osc.Out to vca.In",
  "Connect env.Env to vca.CV",
  "Connect vca.Out to instrument",
].join("\n");

const POLY_PATCH = MONO_PATCH.replace('"Mono Lead"', '"Poly Pad"').replace("Voices 1", "Voices 6");

test("maxSimultaneousNotes distinguishes sequential notes from overlapping chords", () => {
  expect(maxSimultaneousNotes([])).toBe(0);
  expect(
    maxSimultaneousNotes([
      [0, 60, 4, 0.8],
      [4, 62, 4, 0.8],
      [8, 64, 4, 0.8],
    ])
  ).toBe(1);
  expect(
    maxSimultaneousNotes([
      [0, 60, 8, 0.8],
      [0, 64, 8, 0.8],
      [0, 67, 8, 0.8],
      [0, 71, 8, 0.8],
    ])
  ).toBe(4);
  expect(
    maxSimultaneousNotes([
      [0, 60, 6, 0.8],
      [2, 64, 6, 0.8],
      [4, 67, 6, 0.8],
      [6, 71, 4, 0.8],
    ])
  ).toBe(3);
});

test("patch loading preserves polyphony across mono-to-poly switch and supports voicesOverride", () => {
  const chord: Array<[number, number, number, number]> = [
    [0, 60, 8, 0.8],
    [0, 64, 8, 0.8],
    [0, 67, 8, 0.8],
    [0, 71, 8, 0.8],
  ];
  const base = starterSession();
  base.notes[0] = chord;

  const monoDoc = readDocument(MONO_PATCH) as Record<string, unknown>;
  const polyDoc = readDocument(POLY_PATCH) as Record<string, unknown>;
  expect(readDocVoiceCount(monoDoc)).toBe(1);
  expect(readDocVoiceCount(polyDoc)).toBe(6);

  const sr = 48000;
  const engine = new Ensemble(sr);
  const pub = new Publisher();
  const fakeWork: RackConnection = {
    context: { sampleRate: sr },
    port: {
      postMessage(data: RackCommand) {
        const programs = data.programs && { ...engine.programs, ...data.programs };
        if (data.changes) apply(engine, data.changes, programs);
        if (data.g) engine.set(data.g, programs);
      },
    },
  };
  const heldCount = () =>
    engine.parts[0].events.pool.filter((v: { state: string }) => v.state === "held").length;

  // Load mono patch: 1 voice held
  const stagedMono = prepare(base, monoDoc, null, "A", null, 0, null);
  expect(stagedMono.g.settings.voices).toBe(1);
  pub.send(fakeWork, stagedMono.g);
  engine.running = true;
  engine.render(new Float32Array(512), new Float32Array(512));
  expect(heldCount()).toBe(1);

  // Switch live to 6-voice patch: all 4 chord voices held
  const stagedPoly = prepare(stagedMono.g, polyDoc, null, "A", null, 0, null);
  expect(stagedPoly.g.settings.voices).toBe(6);
  pub.send(fakeWork, stagedPoly.g);
  engine.render(new Float32Array(512), new Float32Array(512));
  expect(heldCount()).toBe(4);

  // Load mono patch with explicit 4-voice override: all 4 chord voices held
  const overridden = withDocVoiceCount(monoDoc, 4);
  expect(readDocVoiceCount(overridden)).toBe(4);
  expect(readDocVoiceCount(monoDoc)).toBe(1);
  const stagedOverride = prepare(base, overridden, null, "A", null, 0, null);
  expect(stagedOverride.g.settings.voices).toBe(4);
  pub.send(fakeWork, stagedOverride.g);
  engine.render(new Float32Array(512), new Float32Array(512));
  expect(heldCount()).toBe(4);
});

test("voice labels and Sequence polyphony control highlight chord clamping", () => {
  expect(formatVoiceLabel(1, 1)).toBe("1 voice");
  expect(formatVoiceLabel(4, 1)).toBe("4 voices");
  expect(formatVoiceLabel(6, 2)).toBe("6 voices × 2");

  const warned = pianoVoicesControl(1, 1, 4);
  expect(warned).toContain('class="prVoices warn"');
  expect(warned).toContain('data-k="polyphony"');
  expect(warned).toContain('data-do="voice"');

  const ok = pianoVoicesControl(4, 2, 4);
  expect(ok).toContain('class="prVoices"');
  expect(ok).toContain("×2");
});
