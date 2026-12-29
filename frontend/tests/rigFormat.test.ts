import { expect, test, vi } from "vitest";
import type { RackConnection } from "../src/audio/protocol";
import { Publisher } from "../src/audio/updates";
import { decodeJSON, documentOf, prepare } from "../src/documents/documents";
import { describe, readDocument } from "../src/documents/recipe";
import { upgradeDelayText } from "../src/documents/delayUpgrade";
import { starterSession } from "../src/editor/starter";
import { ensureKit } from "../src/library/kit";
import {
  cloneRig,
  emptyRig,
  hasRigContent,
  validateProjectRig,
  type ProjectRig,
} from "../src/rig/model";
import { bloom } from "./fixtures/presets";

const BASE_PROJECT = `Voltaflora project 1 "Field"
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

const BENCH_PATCH = `Voltaflora patch 1 "warm"
Add osc
Set osc.Wave to Tri
Add vca
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument
`;

const BENCH_FX = `Voltaflora fx 1 "echo"
Add delay as echo
Set echo.Mix to 1
Connect fxin.Stereo to echo.In
Connect echo.Pair to fxout.In
`;

const BENCH_NOTES = `Voltaflora notes 1 "climb"
Bars 2
Meter 4/4
Play E4 at 0 for 8
Play G4 at 16 for 8
`;

const BENCH_DRUMS = `Voltaflora drums 1 "fast"
Bars 2
Meter 4/4
Hits 1 at 0 4 8 12
Hits 3 at 0 2 4 6 8 10 12 14
`;

const BENCH_SKETCH = `Voltaflora sketch 1 "climax"
Bars 2
Tempo 140
Notes "Glass"
Play F4 at 0 for 12
Instrument 2 notes
Play F2 at 0 for 12
Drums "Climax beat"
Hits 1 at 0 4 8 12
`;

function buildBenchKitDoc(id: string): string {
  const g = bloom();
  ensureKit(g);
  return describe(g, "kit", id);
}

function buildFullRig(): ProjectRig {
  const rig = emptyRig();
  rig.bench.patch.warm = BENCH_PATCH;
  rig.bench.fx.echo = BENCH_FX;
  rig.bench.notes.climb = BENCH_NOTES;
  rig.bench.drums.fast = BENCH_DRUMS;
  rig.bench.sketch.climax = BENCH_SKETCH;
  rig.bench.kit.altKit = buildBenchKitDoc("altKit");

  rig.transitions.snap = { quantize: "bar", fade: 0.25 };
  rig.transitions.staggered = {
    quantize: "bar",
    steps: [
      { atBar: 0, apply: ["drums", "fxA"], fade: 0.5 },
      { atBar: 1, apply: ["key", "inst1", "inst2", "tempo"], fade: 0.8, quantize: "bar" },
      { atBar: 2, apply: ["sequence", "set"], fade: 1.0 },
    ],
  };

  rig.states.explore = {
    transition: "snap",
    tempo: 108,
    key: { 1: { root: "D", scale: "Minor" }, 2: null },
    transpose: { 1: 0, 2: -12 },
    loop: [1, 2],
    inst: {
      1: { patch: "warm", notes: "climb", pattern: [1, 2] },
      2: { patch: "$base", pattern: 1 },
    },
    drums: { beat: "fast", kit: "altKit", pattern: [1, 0] },
    fx: { A: "echo", B: "$base" },
    set: { "space.A": 0.65, "2/osc.Tune": 0.5 },
  };
  rig.states.climax = {
    transition: "staggered",
    tempo: 140,
    key: { root: 5, scale: "Phrygian" },
    transpose: 2,
    loop: null,
    sequence: "climax",
    drums: { beat: "$base", kit: "$base" },
  };
  rig.cues.victory = {
    fade: 0.4,
    quantize: "immediate",
    tempo: 128,
    key: null,
    set: { "space.A": 0.9 },
  };
  rig.layers.tension = { quantize: "beat", fx: { A: "echo" }, set: { "space.A": 0.8 } };
  return rig;
}

function buildSessionWithKitAndRig() {
  const parsed = readDocument(BASE_PROJECT);
  const staged = prepare(starterSession(), parsed);
  ensureKit(staged.g);
  staged.g.rig = buildFullRig();
  return staged.g;
}

test("round-trips full rig with all 6 bench kinds, transitions, states, cues, layers, and project Kit", () => {
  const session = buildSessionWithKitAndRig();
  expect(hasRigContent(session.rig)).toBe(true);

  const text1 = describe(session, "project", "Field");
  expect(text1).toContain('\nKit "');
  expect(text1).toContain('\nBench patch "warm"');
  expect(text1).toContain('\nBench fx "echo"');
  expect(text1).toContain('\nBench notes "climb"');
  expect(text1).toContain('\nBench drums "fast"');
  expect(text1).toContain('\nBench sketch "climax"');
  expect(text1).toContain('\nBench kit "altKit"');
  expect(text1).toContain('\nTransition "staggered" ');
  expect(text1).toContain('\nState "explore" ');
  expect(text1).toContain('\nCue "victory" ');
  expect(text1).toContain('\nLayer "tension" ');

  const doc = readDocument(text1);
  const staged = prepare(starterSession(), doc);
  expect(staged.g.kit?.pads.length).toBeGreaterThan(0);
  expect(staged.g.rig).toBeDefined();
  expect(Object.keys(staged.g.rig!.bench.kit)).toEqual(["altKit"]);
  expect(staged.g.rig!.transitions).toEqual(session.rig!.transitions);
  expect(staged.g.rig!.states).toEqual(session.rig!.states);
  expect(staged.g.rig!.cues).toEqual(session.rig!.cues);
  expect(staged.g.rig!.layers).toEqual(session.rig!.layers);

  const text2 = describe(staged.g, "project", "Field");
  expect(text2).toBe(text1);
});

test("round-trips rig through JSON documentOf -> JSON.stringify -> readDocument -> prepare", () => {
  const session = buildSessionWithKitAndRig();
  const doc = documentOf(session, "project", "Field");
  const jsonText = JSON.stringify(doc);

  const decoded = readDocument(jsonText);
  expect(decoded.rig).toEqual(session.rig);

  const staged = prepare(starterSession(), decoded);
  expect(staged.g.rig).toEqual(session.rig);
});

test("preserves backwards compatibility for projects without rig or with empty rig", () => {
  const baseSession = prepare(starterSession(), readDocument(BASE_PROJECT)).g;
  const withoutRig = describe(baseSession, "project", "Field");
  expect(withoutRig).not.toMatch(/^(?:Bench|Transition|State|Cue|Layer) /m);
  expect(documentOf(baseSession, "project", "Field").rig).toBeUndefined();

  const withEmptyRig = { ...baseSession, rig: emptyRig() };
  expect(hasRigContent(withEmptyRig.rig)).toBe(false);
  expect(describe(withEmptyRig, "project", "Field")).toBe(withoutRig);
  expect(documentOf(withEmptyRig, "project", "Field").rig).toBeUndefined();
});

test("preserves g.rig when applying standalone patch, drums, fx, sketch, notes, or kit via prepare", () => {
  const session = buildSessionWithKitAndRig();
  const expectedRig = cloneRig(session.rig!);

  const patchDoc = readDocument(BENCH_PATCH);
  expect(prepare(session, patchDoc, null, "A", null, 0).g.rig).toEqual(expectedRig);

  const drumsDoc = readDocument(BENCH_DRUMS);
  expect(prepare(session, drumsDoc).g.rig).toEqual(expectedRig);

  const fxDoc = readDocument(BENCH_FX);
  expect(prepare(session, fxDoc, null, "A", null, null, { kind: "send", bus: "A" }).g.rig).toEqual(
    expectedRig
  );

  const sketchDoc = readDocument(BENCH_SKETCH);
  expect(prepare(session, sketchDoc).g.rig).toEqual(expectedRig);

  const notesDoc = readDocument(BENCH_NOTES);
  expect(prepare(session, notesDoc, null, "A", null, 0).g.rig).toEqual(expectedRig);

  const kitDoc = readDocument(buildBenchKitDoc("SwapKit"));
  expect(prepare(session, kitDoc).g.rig).toEqual(expectedRig);
});

test("excludes rig from AudioWorklet messages in Publisher.send and compileDelta", () => {
  const session = buildSessionWithKitAndRig();
  const posted: unknown[] = [];
  const work = {
    context: { sampleRate: 48000 },
    port: { postMessage: vi.fn((msg: unknown) => posted.push(msg)) },
  } as unknown as RackConnection;

  const publisher = new Publisher();
  publisher.send(work, session);
  expect(posted).toHaveLength(1);
  const payload = posted[0] as { g?: Record<string, unknown> };
  expect(payload.g).toBeDefined();
  expect(payload.g?.rig).toBeUndefined();

  const updated = { ...session, rig: emptyRig() };
  publisher.compileDelta(work, updated);
  // Changing only `rig` after compileDelta produces no worklet changes.
  publisher.send(work, { ...updated, rig: buildFullRig() });
  expect(posted).toHaveLength(1);
});

test("rejects missing bench refs, wrong bench kind, and missing transition names", () => {
  const missingBench = buildFullRig();
  missingBench.states.explore.inst = { 1: { patch: "nonexistent" } };
  expect(() => validateProjectRig(missingBench)).toThrow(/Unknown bench patch/);

  const wrongBucket = buildFullRig();
  wrongBucket.states.explore.inst = { 1: { patch: "echo" } };
  expect(() => validateProjectRig(wrongBucket)).toThrow(/Unknown bench patch/);

  const wrongDocKind = buildFullRig();
  wrongDocKind.bench.patch.bad = BENCH_FX;
  expect(() => validateProjectRig(wrongDocKind)).toThrow(/wrong document kind/i);

  const missingTransition = buildFullRig();
  missingTransition.states.explore.transition = "ghost";
  expect(() => validateProjectRig(missingTransition)).toThrow(/Unknown transition/);

  const badJson = documentOf(buildSessionWithKitAndRig(), "project", "Field");
  badJson.rig.states.explore.transition = "ghost";
  expect(() => decodeJSON(JSON.stringify(badJson))).toThrow(/Unknown transition/);
});

test("rejects invalid tempo, transpose, loop, slot, bus, knob, pattern, fade, quantize, and atBar", () => {
  const cases: Array<[string, (r: ProjectRig) => void]> = [
    ["tempo low", (r) => (r.states.explore.tempo = 34)],
    ["tempo high", (r) => (r.states.explore.tempo = 251)],
    ["transpose scalar", (r) => (r.states.explore.transpose = 49)],
    ["transpose slot", (r) => (r.states.explore.transpose = { 5: 2 } as never)],
    ["key empty map", (r) => (r.states.explore.key = {} as never)],
    ["key bad root", (r) => (r.states.explore.key = { root: "H", scale: "Minor" })],
    ["key digit string root", (r) => (r.states.explore.key = { root: "2", scale: "Minor" })],
    ["key bad scale", (r) => (r.states.explore.key = { root: "D", scale: "Bogus" as never })],
    [
      "key extra field",
      (r) => (r.states.explore.key = { root: "D", scale: "Minor", extra: 1 } as never),
    ],
    ["key bad slot", (r) => (r.states.explore.key = { 5: { root: "D", scale: "Minor" } } as never)],
    [
      "key slot extra field",
      (r) => (r.states.explore.key = { 1: { root: "D", scale: "Minor", extra: 1 } } as never),
    ],
    ["loop zero", (r) => (r.states.explore.loop = [0, 2])],
    ["loop inverted", (r) => (r.states.explore.loop = [3, 2])],
    ["loop float", (r) => (r.states.explore.loop = [1.5, 2])],
    ["loop > 16", (r) => (r.states.explore.loop = [1, 17])],
    ["inst slot", (r) => (r.states.explore.inst = { 5: { patch: "warm" } } as never)],
    ["fx bus", (r) => (r.states.explore.fx = { D: "echo" } as never)],
    ["knob high", (r) => (r.states.explore.set = { "space.A": 1.2 })],
    ["knob low", (r) => (r.states.explore.set = { "space.A": -0.1 })],
    ["pattern empty", (r) => (r.states.explore.inst = { 1: { pattern: [] } })],
    ["pattern out of range", (r) => (r.states.explore.inst = { 1: { pattern: 17 } })],
    ["negative fade", (r) => (r.transitions.snap.fade = -0.5)],
    ["bad quantize", (r) => (r.transitions.snap.quantize = "phrase" as never)],
    ["empty steps", (r) => (r.transitions.staggered.steps = [])],
    ["negative atBar", (r) => (r.transitions.staggered.steps![0].atBar = -1)],
    ["float atBar", (r) => (r.transitions.staggered.steps![0].atBar = 0.5)],
    ["empty apply", (r) => (r.transitions.staggered.steps![0].apply = [])],
    ["bad apply target", (r) => (r.transitions.staggered.steps![0].apply = ["bogus" as never])],
    ["untrimmed name", (r) => (r.states[" padded "] = {})],
    ["long name", (r) => (r.states["a".repeat(65)] = {})],
    ["reserved $base id", (r) => (r.bench.patch.$base = BENCH_PATCH)],
    ["reserved $base state", (r) => (r.states.$base = {})],
    ["forbidden constructor", (r) => (r.states.constructor = {} as never)],
    ["forbidden prototype", (r) => (r.states.prototype = {})],
    ["bad header title", (r) => (r.bench.patch.warm = 'Voltaflora patch 1 ""\nAdd osc\n')],
    [
      "injected rig header",
      (r) => (r.bench.patch.warm = `${BENCH_PATCH}State "injected" {"tempo":90}\n`),
    ],
  ];

  for (const [label, mutate] of cases) {
    const rig = buildFullRig();
    mutate(rig);
    expect(() => validateProjectRig(rig), label).toThrow();
  }
  const protoRig = buildFullRig();
  Object.defineProperty(protoRig.states, "__proto__", { value: {}, enumerable: true });
  expect(() => validateProjectRig(protoRig), "forbidden __proto__").toThrow();
});

test("supports comments, blank lines, escaped quotes, case-insensitive headers, Send A bench patch, forward refs, and scalar pattern 0", () => {
  const text = `${BASE_PROJECT}

state "boss \\"phase 2\\"" {"transition":"fast","inst":{"1":{"patch":"wet","pattern":0}},"drums":{"pattern":0}}
transition "fast" {"quantize":"bar","fade":0.1}
cue "hit" {"tempo":130}
layer "pad" {"set":{"space.A":0.5}}

bench patch "wet"
# comment inside bench block

Add osc
Send A
Add reverb as verb in A
Connect note.Pitch to osc.Pitch
Connect osc.Out to instrument
Connect Ain.Stereo to verb.In
Connect verb.Out to Aout.In
`;
  const doc = readDocument(text);
  const rig = doc.rig as ProjectRig;
  expect(rig.states['boss "phase 2"'].inst?.[1]?.pattern).toBe(0);
  expect(rig.states['boss "phase 2"'].drums?.pattern).toBe(0);
  expect(rig.bench.patch.wet).toContain("Send A");
  expect(rig.bench.patch.wet).not.toContain("# comment");
  expect(rig.cues.hit.tempo).toBe(130);
  expect(rig.layers.pad.set?.["space.A"]).toBe(0.5);
});

test("rejects forbidden prototype names in plain-text rig headers and leaves Rig sections untouched in upgradeDelayText", () => {
  for (const bad of ["__proto__", "constructor", "prototype"]) {
    expect(() => readDocument(`${BASE_PROJECT}\n\nState "${bad}" {"tempo":120}\n`)).toThrow(
      /Invalid state name/
    );
    expect(() => readDocument(`${BASE_PROJECT}\n\nBench patch "${bad}"\nAdd osc\n`)).toThrow(
      /Invalid bench patch name/
    );
  }
  const legacyWithRig = `Voltaflora project 1 "Legacy"
Patch "Old"
Add osc
Add echo
Connect note.Pitch to osc.Pitch
Connect osc.Out to echo.In
Connect echo.Wet to instrument
Sketch "S"
Bars 1
Tempo 120
Play C4 at 0 for 4
Bench patch "alt"
Add osc
Add echo
Connect note.Pitch to osc.Pitch
Connect osc.Out to echo.In
Connect echo.Wet to instrument
State "alt" {"inst":{"1":{"patch":"alt"}},"set":{"echo.Mix":0.5}}`;
  const upgraded = upgradeDelayText(legacyWithRig);
  expect(upgraded).toContain('State "alt" {"inst":{"1":{"patch":"alt"}},"set":{"echo.Mix":0.5}}');
  const doc = readDocument(legacyWithRig);
  expect(doc.rig?.bench.patch.alt).toContain("Add echo");
});

test("rejects plain-text duplicate ids/states, unknown bench kind, and invalid bench patch syntax", () => {
  const dupBench = `${BASE_PROJECT}

Bench patch "warm"
Add osc
Connect osc.Out to instrument

Bench patch "warm"
Add osc
Connect osc.Out to instrument
`;
  expect(() => readDocument(dupBench)).toThrow(/Duplicate bench patch "warm"/);

  const dupState = `${BASE_PROJECT}

State "a" {"tempo":110}
State "a" {"tempo":120}
`;
  expect(() => readDocument(dupState)).toThrow(/Duplicate state "a"/);

  const badKind = `${BASE_PROJECT}

Bench synth "bad"
Add osc
`;
  expect(() => readDocument(badKind)).toThrow(/Unknown bench kind/);

  const badSyntax = `${BASE_PROJECT}

Bench patch "broken"
TotallyInvalidCommand 123
`;
  expect(() => readDocument(badSyntax)).toThrow(/Bench patch "broken"/);
});
