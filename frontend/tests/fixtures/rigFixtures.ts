import { vi } from "vitest";
import type { RackCommand } from "../../src/audio/protocol";
import { describe } from "../../src/documents/recipe";
import type { Synth, SynthOptions } from "../../src/engine/synthTypes";
import { ensureKit } from "../../src/library/kit";
import { bloom } from "./presets";

export const RIG_PROJECT = `Voltaflora project 1 "Field"
Instruments 2
Patch "Glass"
Add macro as space
Set space.A to 0.5
Add osc
Add filter
Connect note.Pitch to osc.Pitch
Connect osc.Out to filter.In
Connect filter.Out to instrument
Send A
Add reverb as hall in A
Set hall.Decay to 4.0
Set hall.Mix to 1
Set strips.MainVol to 0.72
Set strips.MainSendA to 0.5
Set strips.Inst2SendA to 12%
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
Loop bars 1 to 2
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
Beat 2
Hits 1 at 0 4 8 12

Bench patch "warm"
Add osc
Set osc.Wave to Tri
Add vca
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument

Bench fx "echo"
Add delay as echo
Set echo.Mix to 1
Connect fxin.Stereo to echo.In
Connect echo.Pair to fxout.In

Bench notes "climb"
Bars 2
Meter 4/4
Play E4 at 0 for 8
Play G4 at 16 for 8

Bench drums "fast"
Bars 2
Meter 4/4
Hits 1 at 0 4 8 12
Hits 3 at 0 2 4 6 8 10 12 14

Bench sketch "climax"
Bars 2
Tempo 140
Notes "Glass"
Play F4 at 0 for 12
Instrument 2 notes
Play F2 at 0 for 12
Drums "Climax beat"
Hits 1 at 0 4 8 12

Transition "snap" {"quantize":"bar","fade":0.25}
Transition "staggered" {"quantize":"bar","steps":[{"atBar":0,"apply":["drums","fxA"],"fade":0.5},{"atBar":1,"apply":["inst1","tempo"],"fade":0.8,"quantize":"bar"},{"atBar":2,"apply":["set"],"fade":1}]}
Transition "set-before-swap" {"quantize":"bar","steps":[{"atBar":0,"apply":["set"],"fade":0.3},{"atBar":1,"apply":["fxA"],"fade":0.4}]}

State "explore" {"transition":"snap","tempo":108,"transpose":{"2":-12},"inst":{"1":{"patch":"warm","notes":"climb"}},"drums":{"beat":"fast"},"fx":{"A":"echo"},"set":{"strips.MainSendA":0.65}}
State "explore2" {"transition":"snap","tempo":108,"inst":{"1":{"patch":"warm"}},"fx":{"A":"echo"}}
State "climax" {"tempo":140,"sequence":"climax","drums":{"beat":"$base"}}
State "climax-override" {"tempo":120,"loop":[1,2],"sequence":"climax"}
State "staggered-scene" {"transition":"staggered","tempo":132,"loop":[1,1],"inst":{"1":{"patch":"warm"}},"drums":{"beat":"fast"},"fx":{"A":"echo"},"set":{"strips.MainSendA":0.9}}
State "deferred-echo" {"transition":"set-before-swap","fx":{"A":"echo"},"set":{"strips.MainSendA":0.85,"echo.Feedback":0.75}}

Cue "cavern" {"fade":0.3,"fx":{"A":"echo"},"set":{"space.A":0.7}}
Cue "escalate" {"quantize":"beat","tempo":136,"inst":{"1":{"pattern":1}},"drums":{"pattern":2},"set":{"filter.Cutoff":0.9}}

Layer "underwater" {"fade":0.4,"fx":{"A":"echo"},"set":{"space.A":0.2}}
Layer "tension" {"fade":0.2,"set":{"space.A":0.85}}
Layer "alt-melody" {"inst":{"1":{"notes":"climb"}}}
`;

export const PLAIN_PROJECT = `Voltaflora project 1 "Simple"
Patch "Tone"
Add osc
Add vca
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument

Sketch "Hold"
Bars 1
Tempo 100
Play A3 at 0 for 12
`;

export function buildRigProjectWithKit(): string {
  const g = bloom();
  ensureKit(g);
  const kitBody = describe(g, "kit", "alt-kit").split(/\r?\n/).slice(1).join("\n");
  return `${RIG_PROJECT}\nBench kit "alt-kit"\n${kitBody}\nState "alt-kit-state" {"drums":{"kit":"alt-kit"}}\n`;
}

export type CallRecord = { fn: string; args: unknown[] };

export function createMockSynthHarness(onCall?: (fn: string, args: unknown[]) => void) {
  const calls: CallRecord[] = [];
  let capturedOpts: SynthOptions | null = null;
  const record = (fn: string, ...args: unknown[]): void => {
    onCall?.(fn, args);
    calls.push({ fn, args });
  };
  const factory = (opts: SynthOptions): Synth => {
    capturedOpts = opts;
    return {
      play: async (o) => record("play", o),
      stop: (o) => record("stop", o),
      dispose: () => record("dispose"),
      set: (values, o) => record("set", values, o),
      load: (doc, o) => record("load", doc, o),
      setTempo: (bpm, o) => record("setTempo", bpm, o),
      setTranspose: (semi, o) => record("setTranspose", semi, o),
      setKey: (key, o) => record("setKey", key, o),
      getKey: () => ({ root: 0, scale: "Minor", transpose: 0 }),
      trigger: (spec) => record("trigger", spec),
      setLoop: (bars, o) => record("setLoop", bars, o),
      instrument: (slot) => ({
        set: (doc, o) => record(`inst${slot}.set`, doc, o),
        setPattern: (pat, o) => record(`inst${slot}.setPattern`, pat, o),
      }),
      drums: {
        set: (doc, o) => record("drums.set", doc, o),
        setPattern: (pat, o) => record("drums.setPattern", pat, o),
      },
      fx: (bus) => ({ set: (doc, o) => record(`fx${bus}.set`, doc, o) }),
      sequence: { set: (doc, o) => record("sequence.set", doc, o) },
    };
  };
  return {
    calls,
    factory,
    clear: () => (calls.length = 0),
    emitBar: (bar: number) => capturedOpts?.onBar?.(bar),
    emitStatus: (running: boolean, err: string | null = null) =>
      capturedOpts?.onStatusChange?.(running, err),
  };
}

export function stubAudioWorklet() {
  const messages: RackCommand[] = [];
  const ports: Array<{ onmessage: ((ev: MessageEvent) => void) | null }> = [];
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 48000;
      state = "running";
      destination = {};
      audioWorklet = { addModule: vi.fn(async () => {}) };
      close = vi.fn(async () => {});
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
      connect = vi.fn();
      disconnect = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    }
  );
  return { messages, ports };
}
