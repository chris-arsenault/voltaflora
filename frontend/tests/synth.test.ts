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
Key E Minor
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
Key F Minor
Play F4 at 0 for 12
Instrument 2 notes
Key F Minor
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
  expect(swaps[0].instNotes?.key).toEqual({ root: 4, scale: "Minor" });
  expect(swaps[2].fxConsole?.nodes.some((n) => n.id === "echo")).toBe(true);
  expect(swaps[3].sequence?.bpm).toBe(140);
  expect(swaps[3].sequence?.tracks[0].key).toEqual({ root: 5, scale: "Minor" });
  synth.dispose();
});

test("supports setKey, getKey, pre-play key+transpose sync, load() reset, and onBeat", async () => {
  const { messages, ports } = captureWorklet();
  const beats: Array<[number, number]> = [];
  const keyedProject = project.replace('Notes "Glass"\n', 'Notes "Glass"\nKey D Minor\n');
  const synth = createSynth({
    document: keyedProject,
    onBeat: (beat, bar) => beats.push([beat, bar]),
  });

  expect(synth.getKey()).toEqual({ root: 2, scale: "Minor", transpose: 0 });
  expect(synth.getKey(2)).toEqual({ root: 2, scale: "Major", transpose: 0 });
  expect(() => synth.getKey(3 as never)).toThrow("Instrument 3");

  // Pre-play key + transpose syncs in a single batch with key BEFORE transpose
  synth.setTranspose(3, { instrument: 1 });
  synth.setKey(
    { root: "F#", scale: "Dorian" },
    { from: { root: "D", scale: "Minor" }, mode: "nearest" }
  );
  expect(synth.getKey(1)).toEqual({ root: 6, scale: "Dorian", transpose: 3 });
  expect(synth.getKey(2)).toEqual({ root: 6, scale: "Dorian", transpose: 0 });
  await synth.play();

  const musicalIdx = messages.findIndex((m) => m.musical);
  const runIdx = messages.findIndex((m) => m.run === true);
  expect(musicalIdx).toBeGreaterThanOrEqual(0);
  expect(musicalIdx).toBeLessThan(runIdx);
  const keyCtrl = (instrument: number) => ({
    kind: "key",
    instrument,
    key: { root: 6, scale: "Dorian" },
    fromKey: { root: 2, scale: "Minor" },
    remapMode: "nearest",
    quantize: "immediate",
  });
  expect(messages[musicalIdx]?.musical).toEqual([
    keyCtrl(0),
    keyCtrl(1),
    { kind: "transpose", instrument: 0, semitones: 3, quantize: "immediate" },
  ]);

  ports.at(-1)!.onmessage?.({ data: { beat: 3, beatBar: 2 } } as MessageEvent);
  expect(beats).toEqual([[3, 2]]);

  // Active key override stays in effect across swaps; clearing reveals swapped notes/sketch sourceKey
  synth.instrument(1).set({ notes: altNotes });
  expect(synth.getKey(1)).toEqual({ root: 6, scale: "Dorian", transpose: 3 });
  messages.length = 0;
  synth.setKey(null, { instrument: 1, quantize: "bar" });
  expect(synth.getKey(1)).toEqual({ root: 4, scale: "Minor", transpose: 3 });
  expect(messages.at(-1)?.musical).toEqual([
    { kind: "key", key: null, instrument: 0, quantize: "bar" },
  ]);
  synth.sequence.set(altSketch);
  expect(synth.getKey(1)).toEqual({ root: 5, scale: "Minor", transpose: 3 });
  expect(synth.getKey(2)).toEqual({ root: 6, scale: "Dorian", transpose: 0 });
  synth.setKey(null, { instrument: 2 });
  expect(synth.getKey(2)).toEqual({ root: 5, scale: "Minor", transpose: 0 });

  expect(() => synth.setKey({ root: "H", scale: "Minor" })).toThrow();
  expect(() => synth.setKey({ root: "C", scale: "Bogus" as never })).toThrow();
  expect(() => synth.setKey({ root: "C", scale: "Minor" }, { mode: "bad" as never })).toThrow();
  expect(() =>
    synth.setKey({ root: "C", scale: "Minor" }, { quantize: "loop" as never })
  ).toThrow();

  synth.load(keyedProject);
  expect(synth.getKey(1)).toEqual({ root: 2, scale: "Minor", transpose: 0 });
  expect(synth.getKey(2)).toEqual({ root: 2, scale: "Major", transpose: 0 });
  synth.dispose();
});

test("validates and sends note/chord and drum triggers via trigger()", async () => {
  const { messages } = captureWorklet();
  const kitSuffix =
    '\n\nKit "Club"\nPad 1 {"name":"SubKick"}\nAdd osc\nConnect osc.Out to instrument\nKit bus "Glue"\nAdd reverb\nConnect kit.Pair to reverb.In\nConnect reverb.Out to instrument';
  const synth = createSynth({ document: project + kitSuffix });
  await synth.play();
  messages.length = 0;

  synth.trigger({ degree: 0, octave: 3, duration: "1/8", quantize: "1/16" });
  synth.trigger({
    instrument: 2,
    degree: [-7, 0, 14],
    velocity: 0.7,
    duration: 0.5,
    quantize: "beat",
  });
  synth.trigger({ pitch: ["C4", "E4-50c", 67], inKey: false, duration: "1/4", quantize: "bar" });
  synth.trigger({ drum: 1, velocity: 1, quantize: "immediate" });
  synth.trigger({ drum: "subkick", quantize: "1/8" });
  synth.trigger({ drum: "SNARE", velocity: 0.6 });

  const [t0, t1, t2, ...drums] = messages.map((m) => m.triggers?.[0]);
  expect(t0).toMatchObject({
    kind: "note",
    instrument: 0,
    degrees: [0],
    octave: 3,
    durationSixteenths: 2,
    quantize: "1/16",
  });
  expect(t1).toMatchObject({
    kind: "note",
    instrument: 1,
    degrees: [-7, 0, 14],
    octave: 4,
    durationSec: 0.5,
    velocity: 0.7,
    quantize: "beat",
  });
  expect(t2).toMatchObject({
    kind: "note",
    instrument: 0,
    pitches: [60, 63.5, 67],
    inKey: false,
    durationSixteenths: 4,
    quantize: "bar",
  });
  expect(drums).toEqual([
    { kind: "drum", pad: 0, velocity: 1, quantize: "immediate" },
    { kind: "drum", pad: 0, velocity: 0.9, quantize: "1/8" },
    { kind: "drum", pad: 1, velocity: 0.6, quantize: "immediate" },
  ]);

  const invalid: Array<[unknown, RegExp]> = [
    [{}, /degree or pitch/i],
    [{ degree: 0, pitch: 60 }, /degree or pitch/i],
    [{ drum: 1, degree: 0 }, /cannot also specify/i],
    [{ degree: [] }, /empty/i],
    [{ pitch: [] }, /empty/i],
    [{ degree: 1.5 }, /degree/i],
    [{ degree: 0, octave: 10 }, /octave/i],
    [{ pitch: "Z9" }, /pitch/i],
    [{ degree: 0, duration: "1/3" }, /duration/i],
    [{ degree: 0, duration: 0 }, /duration/i],
    [{ degree: 0, duration: 31 }, /duration/i],
    [{ degree: 0, duration: NaN }, /duration/i],
    [{ degree: 0, velocity: 1.5 }, /velocity/i],
    [{ degree: 0, quantize: "loop" }, /quantize/i],
    [{ drum: 9 }, /Drum pad/i],
    [{ drum: "cowbell" }, /Unknown drum pad/i],
  ];
  for (const [bad, pattern] of invalid) expect(() => synth.trigger(bad as never)).toThrow(pattern);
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
