import { afterEach, describe, expect, test, vi } from "vitest";
import type { MusicalControl } from "../src/audio/protocol";
import type { RigBaseline, RigStageState } from "../src/rig/diff";
import type { RigPatch } from "../src/rig/model";

vi.mock("../src/editor/playback", () => ({ publisher: { compileDelta: () => ({}) } }));
vi.mock("../src/editor/history", () => ({ warmBanks: () => undefined }));

import { studioState } from "../src/editor/state";
import {
  isPerSlotKeyMap,
  readPatchFromForm,
  summarizePatch,
  tryNormalizeKey,
} from "../src/views/performPatchForm";
import { replayPendingMusical } from "../src/views/performSwap";

function fakeForm(fields: Record<string, string>): ParentNode {
  return {
    querySelector(selector: string) {
      const match = /\[data-deck-field="([^"]+)"\]/.exec(selector);
      if (!match || !Object.hasOwn(fields, match[1])) return null;
      return { value: fields[match[1]] };
    },
  } as unknown as ParentNode;
}

function makeStage(
  key: RigStageState["key"],
  transpose: RigStageState["transpose"]
): RigStageState {
  return { key, transpose } as RigStageState;
}

afterEach(() => {
  studioState.work = undefined;
});

describe("replayPendingMusical", () => {
  test("posts one message with all key controls strictly before transpose controls", () => {
    const sent: Array<{ musical?: MusicalControl[] }> = [];
    studioState.work = {
      port: { postMessage: (msg: { musical?: MusicalControl[] }) => sent.push(msg) },
    } as unknown as AudioWorkletNode;

    const stage = makeStage(
      { 1: { root: 2, scale: "Phrygian" }, 2: { root: 9, scale: "Minor" } },
      { 1: 3, 2: -2 }
    );
    replayPendingMusical(stage, { instCount: 2 } as RigBaseline);

    expect(sent).toHaveLength(1);
    expect(sent[0].musical).toEqual([
      { kind: "key", instrument: 0, key: { root: 2, scale: "Phrygian" }, quantize: "immediate" },
      { kind: "key", instrument: 1, key: { root: 9, scale: "Minor" }, quantize: "immediate" },
      { kind: "transpose", instrument: 0, semitones: 3, quantize: "immediate" },
      { kind: "transpose", instrument: 1, semitones: -2, quantize: "immediate" },
    ]);
  });

  test("omits baseline slots by default and emits explicit key/transpose resets when includeResets is true", () => {
    const sent: Array<{ musical?: MusicalControl[] }> = [];
    studioState.work = {
      port: { postMessage: (msg: { musical?: MusicalControl[] }) => sent.push(msg) },
    } as unknown as AudioWorkletNode;

    const baselineStage = makeStage({ 1: null, 2: null }, { 1: 0, 2: 0 });
    replayPendingMusical(baselineStage, { instCount: 2 } as RigBaseline, false);
    expect(sent).toHaveLength(0);

    replayPendingMusical(baselineStage, { instCount: 2 } as RigBaseline, true);
    expect(sent).toHaveLength(1);
    expect(sent[0].musical).toEqual([
      { kind: "key", instrument: 0, key: null, quantize: "immediate" },
      { kind: "key", instrument: 1, key: null, quantize: "immediate" },
      { kind: "transpose", instrument: 0, semitones: 0, quantize: "immediate" },
      { kind: "transpose", instrument: 1, semitones: 0, quantize: "immediate" },
    ]);
  });
});

describe("performPatchForm key helpers", () => {
  test("tryNormalizeKey, isPerSlotKeyMap, and summarizePatch handle valid, reset, per-slot, and malformed inputs", () => {
    expect(tryNormalizeKey({ root: "D", scale: "Phrygian" })).toEqual({
      root: 2,
      scale: "Phrygian",
    });
    expect(summarizePatch({ key: { root: "D", scale: "Phrygian" } })).toEqual(["D Phrygian"]);
    expect(summarizePatch({ key: null })).toEqual(["Key: reset"]);

    const perSlot: RigPatch["key"] = { 1: { root: "D", scale: "Phrygian" }, 2: null };
    expect(isPerSlotKeyMap(perSlot)).toBe(true);
    expect(tryNormalizeKey(perSlot)).toBeNull();
    expect(summarizePatch({ key: perSlot })).toEqual(["Key (per-slot)"]);

    const malformed = [
      {},
      [],
      { root: "H", scale: "Phrygian" },
      { root: 2, scale: "Nonexistent" },
    ] as unknown as Array<RigPatch["key"]>;
    for (const bad of malformed) {
      expect(tryNormalizeKey(bad)).toBeNull();
      expect(isPerSlotKeyMap(bad)).toBe(false);
      expect(summarizePatch({ key: bad })).toEqual([]);
    }
  });

  test("readPatchFromForm preserves per-slot key maps when blank and replaces on reset or global root", () => {
    const perSlot: RigPatch = {
      key: { 1: { root: 2, scale: "Phrygian" }, 2: null },
      tempo: 120,
    };

    const preserved = readPatchFromForm(fakeForm({ keyRoot: "", tempo: "128" }), perSlot, []);
    expect(preserved.key).toEqual({ 1: { root: 2, scale: "Phrygian" }, 2: null });
    expect(preserved.tempo).toBe(128);

    const reset = readPatchFromForm(fakeForm({ keyRoot: "$reset" }), perSlot, []);
    expect(reset.key).toBeNull();

    const global = readPatchFromForm(fakeForm({ keyRoot: "7", keyScale: "Dorian" }), perSlot, []);
    expect(global.key).toEqual({ root: 7, scale: "Dorian" });

    const cleared = readPatchFromForm(
      fakeForm({ keyRoot: "" }),
      { key: { root: 2, scale: "Phrygian" } },
      []
    );
    expect("key" in cleared).toBe(false);
  });
});
