import { afterEach, expect, test, vi } from "vitest";
import { createRig, type RigPatch } from "../src/rig/index";
import { createRigWithSynth } from "../src/rig/rig";
import {
  buildRigProjectWithKit,
  createMockSynthHarness,
  PLAIN_PROJECT,
  RIG_PROJECT,
  stubAudioWorklet,
} from "./fixtures/rigFixtures";

vi.mock("../src/audio/wasmLoader", () => ({ preloadWasmKernel: async () => undefined }));

afterEach(() => {
  vi.unstubAllGlobals();
});

test("snapshots baseline, lists rig inventory, and supports projects without a rig section", () => {
  const mock = createMockSynthHarness();
  const rig = createRigWithSynth({ document: RIG_PROJECT }, mock.factory);

  expect(rig.list()).toEqual({
    bench: {
      patch: ["warm"],
      fx: ["echo"],
      notes: ["climb"],
      drums: ["fast"],
      sketch: ["climax"],
      kit: [],
    },
    transitions: ["snap", "staggered", "set-before-swap"],
    states: [
      "explore",
      "explore2",
      "climax",
      "climax-override",
      "staggered-scene",
      "deferred-echo",
    ],
    cues: ["cavern", "escalate"],
    layers: ["underwater", "tension", "alt-melody"],
  });

  expect(rig.snapshot()).toEqual({
    activeState: null,
    activeLayers: [],
    playing: false,
    tempo: 120,
    loop: [1, 2],
    slots: {
      sequence: "$base",
      inst: {
        1: {
          patch: "$base",
          notes: "$base",
          pattern: [1, 2],
          key: { root: 2, scale: "Major" },
          transpose: 0,
        },
        2: {
          patch: "$base",
          notes: "$base",
          pattern: [1, 1],
          key: { root: 2, scale: "Major" },
          transpose: 0,
        },
      },
      drums: { beat: "$base", kit: "$base", pattern: [1, 2] },
      fx: { A: "$base", B: "$base", C: "$base" },
    },
  });

  const plain = createRigWithSynth({ document: PLAIN_PROJECT }, createMockSynthHarness().factory);
  plain.apply({ tempo: 115, set: { "vca.Level": 0.5 } });
  expect(plain.snapshot().tempo).toBe(115);
  plain.state("$base");
  expect(plain.snapshot().tempo).toBe(100);
});

test("resets state cleanly, diffs minimally, supports keepLayers, and restores $base", () => {
  const mock = createMockSynthHarness();
  const rig = createRigWithSynth({ document: RIG_PROJECT }, mock.factory);

  rig.state("explore");
  expect(mock.calls.map((c) => c.fn)).toEqual([
    "setTempo",
    "setTranspose",
    "inst1.set",
    "drums.set",
    "fxA.set",
    "set",
  ]);
  expect(mock.calls[1].args).toEqual([-12, { instrument: 2, quantize: "bar" }]);

  rig.cue("escalate");
  rig.layer("underwater", true);
  mock.clear();

  rig.state("explore2");
  expect(rig.snapshot().activeState).toBe("explore2");
  expect(rig.snapshot().activeLayers).toEqual([]);
  const fns = mock.calls.map((c) => c.fn);
  expect(fns).not.toContain("fxA.set");
  const inst1Set = mock.calls.find((c) => c.fn === "inst1.set");
  expect((inst1Set?.args[0] as { patch?: string }).patch).toBeUndefined();
  expect((inst1Set?.args[0] as { notes?: string }).notes).toContain("Voltaflora notes 1");
  expect(fns).toContain("setTempo");
  expect(fns).toContain("setTranspose");
  expect(fns).toContain("drums.set");

  rig.layer("tension", true);
  rig.state("explore", { keepLayers: true });
  expect(rig.snapshot().activeLayers).toEqual(["tension"]);

  mock.clear();
  rig.state("$base");
  expect(rig.snapshot().activeState).toBe("$base");
  expect(rig.snapshot().tempo).toBe(120);
  expect(rig.snapshot().slots.fx.A).toBe("$base");
  expect(rig.snapshot().slots.inst[1]?.patch).toBe("$base");
});

test("composes orthogonal cues and preserves manual set overrides across unrelated layers", () => {
  const mock = createMockSynthHarness();
  const rig = createRigWithSynth({ document: RIG_PROJECT }, mock.factory);

  rig.set({ "strips.MainSendA": 0.25 }, { fade: 0.1 });
  mock.clear();

  // Toggling an unrelated layer must NOT snap strips.MainSendA back to $base
  rig.layer("underwater", true);
  expect(mock.calls.map((c) => c.fn)).toEqual(["fxA.set", "set"]);
  expect(mock.calls[1].args).toEqual([{ "space.A": 0.2 }, { fade: 0.4 }]);
  mock.clear();

  rig.layer("underwater", false);
  expect(mock.calls.map((c) => c.fn)).toEqual(["fxA.set", "set"]);
  expect(mock.calls[1].args[0]).toEqual({ "space.A": 0.5 });
  mock.clear();

  // Orthogonal cues compose without clobbering each other
  rig.cue("cavern");
  expect(mock.calls.map((c) => c.fn)).toEqual(["fxA.set", "set"]);
  mock.clear();

  rig.cue("escalate");
  expect(mock.calls.map((c) => c.fn)).toEqual([
    "setTempo",
    "inst1.setPattern",
    "drums.setPattern",
    "set",
  ]);
  expect(rig.snapshot().slots.fx.A).toBe("echo");
  expect(rig.snapshot().tempo).toBe(136);

  // state("$base") clears manual overrides and restores strips.MainSendA
  mock.clear();
  rig.state("$base");
  const restored = mock.calls.find((c) => c.fn === "set")?.args[0] as Record<string, number>;
  expect(restored["strips.MainSendA"]).toBeCloseTo(Math.cbrt(0.5), 5);
});

test("sequence swaps compare tempo/loop against incoming sequence defaults and restore media", () => {
  const mock = createMockSynthHarness();
  const rig = createRigWithSynth({ document: RIG_PROJECT }, mock.factory);

  // climax matches sketch defaults (tempo 140, loop null) -> no redundant setTempo/setLoop
  rig.state("climax");
  expect(mock.calls.map((c) => c.fn)).toEqual(["sequence.set", "drums.set"]);
  expect(rig.snapshot().tempo).toBe(140);
  expect(rig.snapshot().loop).toBeNull();
  mock.clear();

  rig.layer("alt-melody", true);
  expect(mock.calls.map((c) => c.fn)).toEqual(["inst1.set"]);
  mock.clear();

  rig.layer("alt-melody", false);
  expect(mock.calls.map((c) => c.fn)).toEqual(["inst1.set"]);
  expect((mock.calls[0].args[0] as { notes: string }).notes).toContain("Play F4");
  mock.clear();

  rig.state("$base");
  expect(mock.calls.map((c) => c.fn)).toEqual(["sequence.set"]);
  expect(rig.snapshot().tempo).toBe(120);
  expect(rig.snapshot().loop).toEqual([1, 2]);
  mock.clear();

  // climax-override overrides tempo/loop BACK to pre-swap values (120, [1, 2]) -> MUST emit setTempo & setLoop
  rig.state("climax-override");
  expect(mock.calls.map((c) => c.fn)).toEqual(["sequence.set", "setTempo", "setLoop"]);
  expect(mock.calls[1].args).toEqual([120, { quantize: "immediate" }]);
  expect(mock.calls[2].args).toEqual([[1, 2], { quantize: "immediate" }]);
});

test("staggers on exact bars while playing, flattens when paused, and respects idempotent layers", async () => {
  const mock = createMockSynthHarness();
  const userBars: number[] = [];
  const rig = createRigWithSynth(
    { document: RIG_PROJECT, onBar: (b) => userBars.push(b) },
    mock.factory
  );

  // While paused, staggered steps flatten and execute immediately
  rig.state("staggered-scene");
  expect(rig.snapshot().tempo).toBe(132);
  expect(rig.snapshot().slots.inst[1]?.patch).toBe("warm");
  rig.state("$base");
  await rig.play();
  mock.clear();

  rig.state("staggered-scene");
  expect(mock.calls.map((c) => c.fn)).toEqual(["setLoop", "drums.set", "fxA.set"]);
  expect(rig.snapshot().tempo).toBe(120);
  mock.clear();

  // Idempotent layer(name, false) must NOT cancel pending staggered steps
  rig.layer("underwater", false);
  expect(mock.calls).toEqual([]);

  mock.emitBar(2);
  expect(userBars).toEqual([2]);
  expect(mock.calls.map((c) => c.fn)).toEqual(["setTempo", "inst1.set"]);
  expect(mock.calls[1].args[1]).toEqual({ fade: 0.8, quantize: "bar" });
  mock.clear();

  // Supersede before bar 2: cancels bar-2 set and diffs only what landed
  rig.state("$base");
  expect(mock.calls.map((c) => c.fn)).toEqual([
    "setTempo",
    "setLoop",
    "inst1.set",
    "drums.set",
    "fxA.set",
  ]);
  mock.clear();

  mock.emitBar(3);
  expect(mock.calls).toEqual([]);
});

test("defers staggered set knobs until owner swap lands and rolls back atomically on throw", async () => {
  let failOnce = false;
  const mock = createMockSynthHarness((fn) => {
    if (failOnce && fn === "setTempo") {
      failOnce = false;
      throw Error("boom");
    }
  });
  const rig = createRigWithSynth({ document: RIG_PROJECT }, mock.factory);
  await rig.play();
  mock.clear();

  // set-before-swap puts set at bar 0 and fxA at bar 1: strips.MainSendA fires at bar 0, echo.Feedback defers to bar 1 AFTER fxA.set
  rig.state("deferred-echo");
  expect(mock.calls).toEqual([{ fn: "set", args: [{ "strips.MainSendA": 0.85 }, { fade: 0.3 }] }]);
  mock.clear();

  mock.emitBar(2);
  expect(mock.calls.map((c) => c.fn)).toEqual(["fxA.set", "set"]);
  expect(mock.calls[1].args).toEqual([{ "echo.Feedback": 0.75 }, { fade: 0.3 }]);

  // Atomic rollback if immediate execution throws
  rig.state("$base");
  failOnce = true;
  expect(() => rig.state("explore")).toThrow("boom");
  expect(rig.snapshot().activeState).toBe("$base");
});

test("interrupts faded stop on play(), clones apply() patches, and validates errors", async () => {
  const mock = createMockSynthHarness();
  const rig = createRigWithSynth({ document: RIG_PROJECT }, mock.factory);

  await rig.play("staggered-scene", { fade: 0.2 });
  expect(mock.calls.at(-1)).toEqual({ fn: "play", args: [{ fade: 0.2 }] });
  expect(rig.snapshot().playing).toBe(true);
  mock.clear();

  // Faded stop leaves playing=true until worklet finishes, yet play() must interrupt it
  rig.stop({ fade: 0.5 });
  await rig.play({ fade: 0.1 });
  expect(mock.calls).toEqual([
    { fn: "stop", args: [{ fade: 0.5 }] },
    { fn: "play", args: [{ fade: 0.1 }] },
  ]);
  mock.clear();

  // apply() clones caller patch so subsequent mutation does not corrupt internal cue stack
  const adHoc: RigPatch = { tempo: 128, set: { "strips.MainSendA": 0.4 } };
  rig.apply(adHoc, { quantize: "loop" });
  adHoc.tempo = 90;
  adHoc.set!["strips.MainSendA"] = 0.99;
  rig.layer("tension", true);
  expect(rig.snapshot().tempo).toBe(128);

  expect(() =>
    createRigWithSynth(
      { document: 'Voltaflora patch 1 "P"\nAdd osc\nConnect osc.Out to instrument' },
      mock.factory
    )
  ).toThrow(/project/i);
  expect(() => rig.state("missing")).toThrow(/Unknown rig state/);
  expect(() => rig.cue("missing")).toThrow(/Unknown rig cue/);
  expect(() => rig.layer("missing", true)).toThrow(/Unknown rig layer/);
  expect(() => rig.state("explore", { transition: "nope" })).toThrow(/Unknown transition/);
  expect(() => rig.apply({ inst: { 3: { patch: "warm" } } })).toThrow(/Instrument slot 3/);

  rig.dispose();
  expect(() => rig.state("$base")).toThrow(/disposed/i);
});

test("real HeadlessSynth: dead knobs on keepLayers, inst1/inst2 console preservation, deferred stagger, and kit swap", async () => {
  const { messages, ports } = stubAudioWorklet();
  const rig = createRig({ document: buildRigProjectWithKit() });
  await rig.play();

  // 1. Dead knob across patch swap with keepLayers: true must not throw
  rig.layer("underwater", true);
  rig.state("explore2", { keepLayers: true });
  expect(rig.snapshot().activeLayers).toEqual(["underwater"]);

  // 2. Swapping inst1 & inst2 to bench patch and back to $base preserves custom strips.MainVol (no console leakage)
  rig.state("$base");
  messages.length = 0;
  rig.apply({ inst: { 1: { patch: "warm" }, 2: { patch: "warm" } } });
  rig.state("$base");
  const touchedKnobs = messages
    .flatMap((m) => [
      ...(m.changes ?? []).map((c) => `${c[2]}.${c[3]}`),
      ...(m.ramps ?? []).map((r) => `${r[1]}.${r[2]}`),
    ])
    .filter((k) => k.startsWith("strips."));
  expect(touchedKnobs).toEqual([]);

  // 3. Staggered set-before-swap defers echo.Feedback to bar 1 AFTER fxA mounts echo
  rig.state("deferred-echo");
  ports.at(-1)!.onmessage?.({ data: { bar: 2 } } as MessageEvent);
  expect(rig.snapshot().slots.fx.A).toBe("echo");

  // 4. drums.kit swap to bench kit and inst1 swap + restore to $base (with strips.Inst2SendA)
  rig.state("alt-kit-state");
  expect(rig.snapshot().slots.drums.kit).toBe("alt-kit");
  rig.state("explore");
  expect(rig.snapshot().slots.inst[1]?.patch).toBe("warm");
  rig.state("$base");
  expect(rig.snapshot().slots.drums.kit).toBe("$base");
  expect(rig.snapshot().slots.inst[1]?.patch).toBe("$base");

  // 5. Faded stop interrupted by play() + onBeat forwarding through createRig
  rig.stop({ fade: 0.5 });
  await rig.play({ fade: 0.1 });
  expect(rig.snapshot().playing).toBe(true);

  const beats: Array<[number, number]> = [];
  const beatRig = createRig({ document: RIG_PROJECT, onBeat: (b, bar) => beats.push([b, bar]) });
  await beatRig.play();
  ports.at(-1)!.onmessage?.({ data: { beat: 2, beatBar: 1 } } as MessageEvent);
  expect(beats).toEqual([[2, 1]]);
  beatRig.dispose();

  rig.stop();
  rig.dispose();
});

test("diffs State/Cue/Layer keys, staggers key transitions, reports snapshot keys, and forwards trigger()", async () => {
  const keyedRigDoc = `${RIG_PROJECT.replace('Bench notes "climb"\n', 'Bench notes "climb"\nKey E Minor\n').replace('Bench sketch "climax"\nBars 2\nTempo 140\nNotes "Glass"\n', 'Bench sketch "climax"\nBars 2\nTempo 140\nNotes "Glass"\nKey Bb Minor\n')}
Bench notes "pat-notes"
Bars 2
Meter 4/4
Instrument order 1 2
Pattern 1
Play A3 at 0 for 8
Play C4 at 8 for 8
Pattern 2
Play E4 at 0 for 8
Play A3 at 8 for 8
Transition "key-stagger" {"quantize":"bar","steps":[{"atBar":0,"apply":["tempo"]},{"atBar":1,"apply":["key"]}]}
State "dark" {"key":{"root":"F","scale":"Minor"},"transpose":-2}
State "stagger-key" {"transition":"key-stagger","tempo":130,"key":{"root":"G","scale":"Dorian"}}
Cue "slot-key" {"key":{"1":{"root":"A","scale":"Phrygian"}}}
Layer "modal" {"key":{"1":{"root":"C#","scale":"Lydian"}}}
Layer "reset-slot1" {"key":{"1":null}}
Layer "pat-melody" {"inst":{"1":{"notes":"pat-notes"}}}
`;
  const mock = createMockSynthHarness();
  const rig = createRigWithSynth({ document: keyedRigDoc }, mock.factory);

  // State with key + transpose emits setKey BEFORE setTranspose; reset-slot1 layer nulls slot 1 and restores on off
  rig.state("dark");
  expect(mock.calls.map((c) => c.fn)).toEqual(["setKey", "setTranspose"]);
  expect(mock.calls[0].args).toEqual([{ root: 5, scale: "Minor" }, { quantize: "immediate" }]);
  expect(rig.snapshot().slots.inst[1]?.key).toEqual({ root: 5, scale: "Minor" });
  mock.clear();

  rig.layer("reset-slot1", true);
  expect(mock.calls).toEqual([
    { fn: "setKey", args: [null, { instrument: 1, quantize: "immediate" }] },
  ]);
  expect(rig.snapshot().slots.inst[1]?.key).toEqual({ root: 2, scale: "Major" });
  expect(rig.snapshot().slots.inst[2]?.key).toEqual({ root: 5, scale: "Minor" });
  mock.clear();
  rig.layer("reset-slot1", false);
  expect(mock.calls).toEqual([
    {
      fn: "setKey",
      args: [
        { root: 5, scale: "Minor" },
        { instrument: 1, quantize: "immediate" },
      ],
    },
  ]);
  mock.clear();

  // Layer modal overrides slot 1 over state, then $base resets globally, then bench notes/sketch/patterned keys show in snapshot
  rig.layer("modal", true);
  expect(rig.snapshot().slots.inst[1]?.key).toEqual({ root: 1, scale: "Lydian" });
  rig.state("$base");
  expect(rig.snapshot().slots.inst[1]?.key).toEqual({ root: 2, scale: "Major" });
  rig.layer("alt-melody", true);
  expect(rig.snapshot().slots.inst[1]?.key).toEqual({ root: 4, scale: "Minor" });
  rig.layer("pat-melody", true);
  expect(rig.snapshot().slots.inst[1]?.key).toEqual({ root: 9, scale: "Minor" });
  rig.state("climax");
  expect(rig.snapshot().slots.inst[1]?.key).toEqual({ root: 10, scale: "Minor" });

  // Staggered "key" transition executes setKey on bar 1
  await rig.play();
  mock.clear();
  rig.state("stagger-key");
  expect(mock.calls.map((c) => c.fn)).not.toContain("setKey");
  mock.clear();
  mock.emitBar(2);
  expect(mock.calls).toEqual([
    { fn: "setKey", args: [{ root: 7, scale: "Dorian" }, { quantize: "bar" }] },
  ]);

  // Cue per-slot key, slot bounds validation, and trigger forwarding
  rig.cue("slot-key");
  expect(rig.snapshot().slots.inst[1]?.key).toEqual({ root: 9, scale: "Phrygian" });
  expect(() => rig.apply({ key: { 3: { root: "C", scale: "Minor" } } })).toThrow(
    /Instrument slot 3/
  );

  mock.clear();
  rig.trigger({ degree: [0, 2, 4], quantize: "1/16" });
  expect(mock.calls).toEqual([{ fn: "trigger", args: [{ degree: [0, 2, 4], quantize: "1/16" }] }]);

  rig.dispose();
  expect(() => rig.trigger({ drum: 1 })).toThrow(/disposed/i);
});
