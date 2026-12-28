import { afterEach, expect, test, vi } from "vitest";
import { createSynth } from "../src/engine/synth";
import type { RackCommand } from "../src/audio/protocol";

vi.mock("../src/audio/wasmLoader", () => ({ preloadWasmKernel: async () => undefined }));

const project = `Voltaflora project 1 "Field"
Patch "Glass"
Add macro as space
Add osc
Add filter
Connect osc.Out to filter.In
Connect filter.Out to instrument
Map space.A to filter.Cutoff by 0.4 with {"slew":20}
Sketch "Loop"
Bars 1
Tempo 90
Play D3 at 0 for 12`;

function captureWorklet() {
  const messages: RackCommand[] = [];
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 48000;
      state = "running";
      audioWorklet = { addModule: vi.fn() };
      close = async () => {};
    }
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      constructor(readonly context: AudioContext) {}
      port = { postMessage: (msg: RackCommand) => messages.push(structuredClone(msg)) };
      connect = vi.fn();
      disconnect = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    }
  );
  return messages;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a fixed project receives a single batch per changed frame and retains knobs across stops", async () => {
  const messages = captureWorklet();
  const synth = createSynth({ document: project });
  synth.set("space.A", -1);
  await synth.play();
  const rack = messages.find((m) => m.g)!.g!;
  expect(rack.nodes.find((n) => n.id === "space")?.p.A).toBe(0);
  expect(rack.notes[0]).toHaveLength(1);
  messages.length = 0;
  const frame = { "space.A": 0.5, "filter.Res": 2 };
  expect(() => synth.setMany({ ...frame, "space.Z": 0 })).toThrow("space.Z");
  expect(() => synth.set("filter.Res", NaN)).toThrow("filter.Res");
  synth.setMany(frame);
  synth.setMany(frame);
  expect(messages).toEqual([
    {
      changes: [
        [0, "control", "space", "A", 0.5],
        [0, "control", "filter", "Res", 1],
      ],
    },
  ]);
  synth.stop();
  synth.set("space.A", 0.8);
  await synth.play();
  expect(messages.filter((m) => m.changes).at(-1)?.changes).toEqual([
    [0, "control", "space", "A", 0.8],
  ]);
  expect(messages.some((m) => m.g)).toBe(false);
  synth.dispose();
  await expect(synth.play()).rejects.toThrow("disposed");
});

test("stopping during startup cancels the pending play", async () => {
  const messages = captureWorklet();
  const synth = createSynth({ document: project });
  const pending = synth.play();
  synth.stop();
  await pending;
  expect(messages.some((m) => m.run)).toBe(false);
  synth.dispose();
});

test("patches keep their own gates and automation without an audition phrase", async () => {
  const messages = captureWorklet();
  const synth = createSynth({
    document: `Voltaflora patch 1 "Drone"
Add osc
Connect osc.Out to instrument
Automate osc.Tune Linear [[0,0.5],[1,0.6]]`,
  });
  expect(() => synth.set("osc.Tune", 0.2)).toThrow("automated");
  await synth.play();
  const rack = messages.find((message) => message.g)!.g!;
  expect(rack.notes[0]).toEqual([]);
  expect(rack.lanes[0][0].dest).toBe("osc.Tune");
  synth.dispose();
});
