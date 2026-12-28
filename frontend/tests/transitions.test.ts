import { expect, test } from "vitest";
import { blankRack, prepare } from "../src/documents/documents";
import { readDocument } from "../src/documents/recipe";
import { deepCloneFallback } from "../src/engine/clone";
import { consoleTrack } from "../src/engine/consoleSplit";
import { Ensemble } from "../src/engine/ensemble";
import type { ModuleNode } from "../src/engine/model";
import { compileSession } from "../src/engine/programs";
import {
  addInstrument,
  extractInstrument,
  replaceInstrument,
} from "../src/library/multiInstrument";
import { addSend, strips } from "../src/library/sketch";
import { make } from "../src/modules/modules";
import { bloom } from "./fixtures/presets";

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

const altFx = `Voltaflora fx 1 "Echo"
Add delay as echo
Set echo.Mix to 1
Connect fxin.Stereo to echo.In
Connect echo.Pair to fxout.In`;

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

test("compiles console separately from inst0 and keeps Send B reverb tails ringing when Instrument 1 swaps", () => {
  const g = bloom();
  addSend(g, 0, "reverb", "B");
  addInstrument(g);
  strips(g).p.MainSendB = 0.85;
  strips(g).p.MainSendA = 0;
  strips(g).p.Inst2SendA = 0;
  strips(g).p.Inst2SendB = 0;
  g.notes[0] = [[0, 60, 16, 0.9, { id: "m1" }]];

  const sr = 24000;
  const beforeProgs = compileSession(g, sr);
  expect(beforeProgs.inst0).toBeDefined();
  expect(beforeProgs.console).toBeDefined();

  const engine = new Ensemble(sr);
  engine.set(g, beforeProgs);
  expect(engine.console).not.toBeNull();
  engine.running = true;

  const warmL = new Float32Array(4000);
  const warmR = new Float32Array(4000);
  engine.render(warmL, warmR);
  expect(rms(warmL) + rms(warmR)).toBeGreaterThan(0.02);

  const silent = extractInstrument(g, 0);
  silent.nodes = [make("osc"), make("vca"), make("instout", "instout")];
  silent.nodes[1].p.Level = 0;
  silent.wires = [
    ["note.Pitch", "osc.Pitch"],
    ["osc.Out", "vca.In"],
    ["vca.Out", "instout.In"],
  ];
  silent.mods = [];
  replaceInstrument(g, 0, silent);

  const afterProgs = compileSession(g, sr, beforeProgs);
  expect(afterProgs.inst0).not.toBe(beforeProgs.inst0);
  expect(afterProgs.console).toBe(beforeProgs.console);

  const prevConsole = engine.console;
  engine.set(g, afterProgs);
  expect(engine.console).toBe(prevConsole);

  const tailL = new Float32Array(2000);
  const tailR = new Float32Array(2000);
  engine.render(tailL, tailR);
  expect(rms(tailL) + rms(tailR)).toBeGreaterThan(0.0005);
});

test("ramps continuous knobs smoothly while snapping integer params", () => {
  const sr = 24000;
  const g = prepare(blankRack(), readDocument(project)).g;
  const engine = new Ensemble(sr);
  engine.set(g);
  engine.running = true;

  const cutoffStart = (g.nodes as ModuleNode[]).find((n) => n.id === "filter")!.p.Cutoff;
  engine.transitions.queueRamps(engine, [
    [0, "filter", "Cutoff", 1, 0.2],
    [0, "osc", "Wave", 1, 0.2],
  ]);

  const half = new Float32Array(Math.round(sr * 0.1));
  engine.render(half, new Float32Array(half.length));
  const nodes = engine.parts[0].track.nodes as ModuleNode[];
  const midCutoff = nodes.find((n) => n.id === "filter")!.p.Cutoff;
  const wave = nodes.find((n) => n.id === "osc")!.p.Wave;
  expect(wave).toBe(1);
  expect(midCutoff).toBeGreaterThan(cutoffStart + 0.1);
  expect(midCutoff).toBeLessThan(0.95);

  const rest = new Float32Array(Math.round(sr * 0.15));
  engine.render(rest, new Float32Array(rest.length));
  expect(nodes.find((n) => n.id === "filter")!.p.Cutoff).toBeCloseTo(1, 5);
});

test("dip-swaps one instrument over total fade time while the other instrument keeps playing", () => {
  const sr = 24000;
  const g = prepare(blankRack(), readDocument(project)).g;
  const nextPatchSession = prepare(
    structuredClone(g),
    readDocument(altPatch),
    null,
    "A",
    null,
    1
  ).g;
  const programs = compileSession(g, sr);
  const deltaPrograms = compileSession(nextPatchSession, sr, programs);

  const engine = new Ensemble(sr);
  engine.set(g, programs);
  engine.running = true;

  engine.transitions.queueSwap(engine, {
    scope: "inst1",
    fade: 0.2,
    quantize: "immediate",
    instPatch: extractInstrument(nextPatchSession, 1),
    programs: { inst1: deltaPrograms.inst1 },
  });

  const l1 = new Float32Array(Math.round(sr * 0.11));
  engine.render(l1, new Float32Array(l1.length));
  expect(rms(l1)).toBeGreaterThan(0.01);
  expect(engine.parts[1].track.name).toBe("Warm");
  expect(engine.transitions.inst[1].value).toBeLessThan(0.5);

  const l2 = new Float32Array(Math.round(sr * 0.12));
  engine.render(l2, new Float32Array(l2.length));
  expect(engine.transitions.inst[1].value).toBe(1);
  expect(rms(l2)).toBeGreaterThan(0.01);
});

test("quantizes tempo, transpose, and loop changes to bar boundaries", () => {
  const sr = 12000;
  const g = prepare(blankRack(), readDocument(project)).g;
  const engine = new Ensemble(sr);
  engine.set(g);
  engine.running = true;

  engine.transitions.queueMusical(engine, [
    { kind: "tempo", bpm: 150, quantize: "bar" },
    { kind: "transpose", semitones: 7, instrument: 0, quantize: "bar" },
    { kind: "loop", loop: [1, 2], quantize: "bar" },
  ]);

  const before = new Float32Array(sr);
  engine.render(before, new Float32Array(before.length));
  expect(engine.g.bpm).toBe(120);
  expect(engine.parts[0].events.transpose).toBe(0);

  const across = new Float32Array(sr + 256);
  engine.render(across, new Float32Array(across.length));
  expect(engine.g.bpm).toBe(150);
  expect(engine.parts[0].events.transpose).toBe(7);
  expect(engine.g.loop).toEqual([1, 2]);
  const pool = engine.parts[0].events.pool as Array<{ state: string; pitch: number }>;
  expect(pool.find((v) => v.state === "held")?.pitch).toBe(64);
});

test("dip-swaps Send A fx via host.fxGainA without dipping dry instruments", () => {
  const sr = 24000;
  const g = prepare(blankRack(), readDocument(project)).g;
  const nextFxSession = prepare(structuredClone(g), readDocument(altFx), null, "A", null, null, {
    kind: "send",
    bus: "A",
  }).g;
  const programs = compileSession(g, sr);
  const deltaPrograms = compileSession(nextFxSession, sr, programs);
  expect(deltaPrograms.inst0).toBe(programs.inst0);
  expect(deltaPrograms.inst1).toBe(programs.inst1);
  expect(deltaPrograms.console).not.toBe(programs.console);

  const engine = new Ensemble(sr);
  engine.set(g, programs);
  engine.running = true;

  const con = consoleTrack(nextFxSession);
  engine.transitions.queueSwap(engine, {
    scope: "fxA",
    fade: 0.2,
    quantize: "immediate",
    fxConsole: {
      nodes: structuredClone(con.nodes),
      wires: structuredClone(con.wires),
      mods: structuredClone(con.mods),
      lanes: structuredClone(con.lanes),
    },
    programs: { console: deltaPrograms.console },
  });

  const prevInst0 = engine.parts[0];
  const l1 = new Float32Array(Math.round(sr * 0.11));
  engine.render(l1, new Float32Array(l1.length));
  expect(rms(l1)).toBeGreaterThan(0.01);
  expect(engine.parts[0]).toBe(prevInst0);
  expect((engine.console?.track.nodes as ModuleNode[]).some((n) => n.id === "echo")).toBe(true);

  const l2 = new Float32Array(Math.round(sr * 0.12));
  engine.render(l2, new Float32Array(l2.length));
  expect(engine.transitions.fx[0].value).toBe(1);
});

test("faded stop ramps master gain to zero and invokes onStopped", () => {
  const sr = 12000;
  const g = prepare(blankRack(), readDocument(project)).g;
  const engine = new Ensemble(sr);
  engine.set(g);
  let stopped = false;
  engine.transitions.onStopped = () => {
    stopped = true;
  };
  engine.transitions.startPlay(engine, 0.05);
  expect(engine.running).toBe(true);
  expect(engine.transitions.master.value).toBe(0);

  const up = new Float32Array(Math.round(sr * 0.06));
  engine.render(up, new Float32Array(up.length));
  expect(engine.transitions.master.value).toBe(1);

  engine.transitions.startStop(engine, 0.05);
  expect(engine.running).toBe(true);
  expect(stopped).toBe(false);

  const down = new Float32Array(Math.round(sr * 0.06));
  engine.render(down, new Float32Array(down.length));
  expect(stopped).toBe(true);
  expect(engine.running).toBe(false);
  expect(engine.transitions.master.value).toBe(1);
});

test("deepCloneFallback clones nested session structures and typed arrays without structuredClone", () => {
  const sample = new Float32Array([0.25, -0.5, 0.75]);
  const src = {
    name: "Patch",
    meter: [4, 4],
    nodes: [{ id: "osc", p: { Level: 0.8 }, data: sample }],
    tags: new Set(["warm", "pad"]),
    map: new Map([["a", { x: 1 }]]),
  };
  const copy = deepCloneFallback(src);
  expect(copy).toEqual(src);
  expect(copy).not.toBe(src);
  expect(copy.nodes[0]).not.toBe(src.nodes[0]);
  expect(copy.nodes[0].data).toBeInstanceOf(Float32Array);
  expect(copy.nodes[0].data).not.toBe(sample);
  copy.nodes[0].data[0] = 0;
  expect(sample[0]).toBe(0.25);
});
