import { afterEach, expect, test, vi } from "vitest";
import { createSynth } from "../src/engine/synth";
import type { RackCommand } from "../src/audio/protocol";

vi.mock("../src/audio/wasmLoader", () => ({ preloadWasmKernel: async () => undefined }));

const project = `Voltaflora project 1 "Field"
Instruments 2
Patch "Glass"
Add macro as space
Add osc
Add filter
Connect note.Pitch to osc.Pitch
Connect osc.Out to filter.In
Connect filter.Out to instrument
Map space.A to filter.Cutoff by 0.4 with {"slew":20}
Send A
Add reverb as hall in A
Set hall.Decay to 4.0
Set hall.Mix to 1
Set strips.MainSendA to 0.5
Set strips.Inst2SendA to 0.3
Connect Ain.Stereo to hall.In
Connect hall.Out to Aout.In

Instrument 2 "Bass"
Add osc
Add vca
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument

Sketch "Loop"
Bars 2
Tempo 120
Notes "Glass"
Instrument order 1 2
Pattern 1
Play D3 at 0 for 12
Pattern 2
Play A3 at 0 for 12
Instrument 2 notes
Instrument order 1 1
Pattern 1
Play D2 at 0 for 12
Drums "Beat"
Drum order 1 2
Beat 1
Hits 1 at 0 8
Hits 2 at 4 12
Beat 2
Hits 1 at 0 4 8 12
Hits 2 at 4 12`;

const altPatch = `Voltaflora patch 1 "Warm"
Add osc
Set osc.Wave to Tri
Add vca
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument`;

const altNotes = `Voltaflora notes 1 "Climb"
Bars 2
Meter 4/4
Play E4 at 0 for 8
Play G4 at 16 for 8`;

const altDrums = `Voltaflora drums 1 "Fast"
Bars 2
Meter 4/4
Hits 1 at 0 4 8 12
Hits 3 at 0 2 4 6 8 10 12 14`;

const altFx = `Voltaflora fx 1 "Echo"
Add delay as echo
Set echo.Mix to 1
Connect fxin.Stereo to echo.In
Connect echo.Pair to fxout.In`;

const altSketch = `Voltaflora sketch 1 "Climax"
Bars 2
Tempo 140
Notes "Glass"
Play F4 at 0 for 12
Instrument 2 notes
Play F2 at 0 for 12
Drums "Climax beat"
Hits 1 at 0 4 8 12`;

function captureWorklet() {
  const messages: RackCommand[] = [];
  const addModule = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const connects: unknown[] = [];
  const ports: Array<{ onmessage: ((ev: MessageEvent) => void) | null }> = [];
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 48000;
      state = "running";
      destination = { kind: "default-destination" };
      audioWorklet = { addModule };
      close = close;
    }
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: (msg: RackCommand) => messages.push(structuredClone(msg)),
      };
      constructor(readonly context: AudioContext) {
        ports.push(this.port);
      }
      connect = vi.fn((dest: unknown) => connects.push(dest));
      disconnect = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    }
  );
  return { messages, addModule, close, connects, ports };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("consolidates set(values, { fade }) with atomic validation, zero-fade batches, and ramps", async () => {
  const { messages } = captureWorklet();
  const synth = createSynth({ document: project });
  synth.set({ "space.A": -1 });
  await synth.play();
  const rack = messages.find((m) => m.g)!.g!;
  expect(rack.nodes.find((n) => n.id === "space")?.p.A).toBe(0);
  expect(rack.notes[0]).toHaveLength(2);
  messages.length = 0;

  const frame = { "space.A": 0.5, "filter.Res": 2 };
  expect(() => synth.set({ ...frame, "space.Z": 0 })).toThrow("space.Z");
  expect(() => synth.set({ "filter.Res": NaN })).toThrow("filter.Res");
  expect(() => synth.set(frame, { fade: -1 })).toThrow("fade");

  synth.set(frame);
  synth.set(frame);
  expect(messages).toEqual([
    {
      changes: [
        [0, "control", "space", "A", 0.5],
        [0, "control", "filter", "Res", 1],
      ],
    },
  ]);

  messages.length = 0;
  synth.set({ "space.A": 0.9, "2/vca.Level": 0.4 }, { fade: 2.5 });
  expect(messages).toEqual([
    {
      ramps: [
        [0, "space", "A", 0.9, 2.5],
        [1, "vca", "Level", 0.4, 2.5],
      ],
    },
  ]);

  synth.stop();
  synth.set({ "space.A": 0.8 });
  await synth.play({ fade: 1.5 });
  expect(messages.filter((m) => m.changes).at(-1)?.changes).toEqual([
    [0, "control", "space", "A", 0.8],
  ]);
  expect(messages.at(-1)).toMatchObject({ mode: 0, run: true, fade: 1.5 });
  expect(messages.some((m) => m.g)).toBe(false);

  synth.dispose();
  await expect(synth.play()).rejects.toThrow("disposed");
});

test("shares host AudioContext and destination without duplicating addModule or closing host context", async () => {
  const { addModule, connects } = captureWorklet();
  const hostClose = vi.fn(async () => {});
  const hostCtx = {
    sampleRate: 48000,
    state: "running",
    destination: { kind: "host-default" },
    audioWorklet: { addModule },
    close: hostClose,
  } as unknown as AudioContext;
  const musicBus = { kind: "music-gain" } as unknown as AudioNode;

  const a = createSynth({ document: project, context: hostCtx, destination: musicBus });
  const b = createSynth({ document: project, context: hostCtx, destination: musicBus });
  await Promise.all([a.play(), b.play()]);

  expect(addModule).toHaveBeenCalledTimes(1);
  expect(connects).toEqual([musicBus, musicBus]);

  a.dispose();
  b.dispose();
  expect(hostClose).not.toHaveBeenCalled();
});

test("emits onBar and onStatusChange on faded stop, and cancels pending play on stop", async () => {
  const { messages, ports } = captureWorklet();
  const bars: number[] = [];
  const statuses: boolean[] = [];
  const synth = createSynth({
    document: project,
    onBar: (bar) => bars.push(bar),
    onStatusChange: (running) => statuses.push(running),
  });

  const pending = synth.play();
  synth.stop();
  await pending;
  expect(messages.some((m) => m.run)).toBe(false);

  await synth.play();
  ports.at(-1)!.onmessage?.({ data: { bar: 2 } } as MessageEvent);
  expect(bars).toEqual([2]);

  synth.stop({ fade: 1.2 });
  expect(messages.at(-1)).toMatchObject({ mode: 0, run: false, fade: 1.2 });
  expect(statuses.at(-1)).toBe(true);
  ports.at(-1)!.onmessage?.({ data: { stopped: true } } as MessageEvent);
  expect(statuses.at(-1)).toBe(false);
  synth.dispose();
});

test("validates and sends musical controls (tempo, transpose, loop, patterns) and slot dip-swaps", async () => {
  const { messages } = captureWorklet();
  const synth = createSynth({ document: project });
  await synth.play();
  messages.length = 0;

  expect(() => synth.setTempo(10)).toThrow("Tempo");
  synth.setTempo(136, { quantize: "bar" });
  expect(() => synth.setTranspose(100)).toThrow("Transpose");
  synth.setTranspose(-3, { instrument: 2, quantize: "beat" });
  expect(() => synth.setLoop([0, 2])).toThrow("Loop");
  synth.setLoop([1, 2], { quantize: "bar" });
  synth.setLoop(null, { quantize: "loop" });
  synth.instrument(1).setPattern(2, { quantize: "bar" });
  expect(() => synth.instrument(1).setPattern(9)).toThrow("Pattern 9");
  synth.drums.setPattern([2, 1], { quantize: "bar" });

  expect(messages.map((m) => m.musical?.[0])).toEqual([
    { kind: "tempo", bpm: 136, quantize: "bar" },
    { kind: "transpose", semitones: -3, instrument: 1, quantize: "beat" },
    { kind: "loop", loop: [0, 2], quantize: "bar" },
    { kind: "loop", loop: null, quantize: "loop" },
    { kind: "instPattern", instrument: 0, order: [2, 2], quantize: "bar" },
    { kind: "drumPattern", order: [2, 1], quantize: "bar" },
  ]);

  messages.length = 0;
  synth.instrument(2).set({ patch: altPatch, notes: altNotes }, { fade: 4, quantize: "bar" });
  synth.drums.set(altDrums, { fade: 2 });
  synth.fx("A").set(altFx, { fade: 3 });
  synth.sequence.set(altSketch, { fade: 2, quantize: "loop" });
  synth.load(project, { fade: 5 });

  const swaps = messages.map((m) => m.swap!);
  expect(swaps.map((s) => [s.scope, s.fade, s.quantize])).toEqual([
    ["inst1", 4, "bar"],
    ["drums", 2, "immediate"],
    ["fxA", 3, "immediate"],
    ["sequence", 2, "loop"],
    ["project", 5, "immediate"],
  ]);
  expect(swaps[0].instPatch?.name).toBe("Warm");
  expect(swaps[0].instNotes?.notes?.length).toBe(2);
  expect(swaps[2].fxConsole?.nodes.some((n) => n.id === "echo")).toBe(true);
  expect(swaps[3].sequence?.bpm).toBe(140);
  synth.dispose();
});

test("patches keep their own gates and automation without an audition phrase", async () => {
  const { messages } = captureWorklet();
  const synth = createSynth({
    document: `Voltaflora patch 1 "Drone"
Add osc
Connect osc.Out to instrument
Automate osc.Tune Linear [[0,0.5],[1,0.6]]`,
  });
  expect(() => synth.set({ "osc.Tune": 0.2 })).toThrow("automated");
  await synth.play();
  const rack = messages.find((message) => message.g)!.g!;
  expect(rack.notes[0]).toEqual([]);
  expect(rack.lanes[0][0].dest).toBe("osc.Tune");
  synth.dispose();
});
