import { expect, test } from "vitest";
import type { TriggerPayload, TriggerQuantize } from "../src/audio/protocol";
import { blankRack, prepare } from "../src/documents/documents";
import { readDocument } from "../src/documents/recipe";
import { Ensemble } from "../src/engine/ensemble";
import { compileSession } from "../src/engine/programs";
import { ensureKit } from "../src/library/kit";
import { extractInstrument, replaceInstrument } from "../src/library/multiInstrument";
import { bloom } from "./fixtures/presets";
import { Rack } from "./workletHarness";

const POLY_PROJECT = `Voltaflora project 1 "KeyTrigger"
Patch "Lead"
Voices 4
Add osc
Add env
Add vca
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
Sketch "CMaj"
Bars 2
Meter 4/4
Tempo 120
Key C Major
Play E4 at 0 for 4
Play D4 at 4 for 4
Play C4 at 8 for 4
Play E4 at 16 for 4
Play D4 at 20 for 4
Drums "Empty"
Pad 1 plays kick on 1/16
Pad 2 plays snare on 1/16
Pad 3 plays hat on 1/16`;

const MONO_PATCH = `Voltaflora patch 1 "Mono"
Voices 1
Add osc
Add vca
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument`;

const TWO_INST_PROJECT = `Voltaflora project 1 "Dual"
Instruments 2
Patch "Lead1"
Voices 4
Add osc
Add vca
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument
Instrument 2 "Lead2"
Voices 4
Add osc
Add vca
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument
Sketch "OneBar"
Bars 1
Meter 4/4
Tempo 120
Key C Major
Play E4 at 0 for 4
Instrument 2 notes
Play C4 at 0 for 4`;

const MODULAR_KIT_PROJECT = `Voltaflora project 1 "ModKit"
Patch "Silent"
Voices 4
Add osc
Add vca
Set vca.Level to 0
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect vca.Out to instrument
Sketch "Quiet"
Bars 1
Meter 4/4
Tempo 120
Playback clip
Pad 1 plays kick on 1/16
Pad 2 plays snare on 1/16
Pad 3 plays hat on 1/16
Kit "ModPads"
Pad 1 {"name":"Kick","level":1,"pan":0,"gate":100,"choke":0}
Add kick as body
Set body.Decay to 180 ms
Connect note.Trigger to body.Trigger
Connect note.Pitch to body.Pitch
Connect note.Velocity to body.Velocity
Connect body.Out to instrument
Pad 2 {"name":"OpenHat","level":1,"pan":0,"gate":120,"choke":1}
Add snare as body
Set body.Decay to 120 ms
Connect note.Trigger to body.Trigger
Connect note.Pitch to body.Pitch
Connect note.Velocity to body.Velocity
Connect body.Out to instrument
Pad 3 {"name":"ClosedHat","level":0.8,"pan":0,"gate":80,"choke":1}
Add metal as body
Set body.Decay to 60 ms
Connect note.Trigger to body.Trigger
Connect note.Velocity to body.Velocity
Connect body.Out to instrument
Kit bus "Bus"
Add reverb as room
Set room.Decay to 0.5 s
Set room.Mix to 0
Connect kit.Pair to room.In
Connect room.Out to instrument`;

const noteTrig = (
  extra: Partial<Extract<TriggerPayload, { kind: "note" }>>,
  quantize: TriggerQuantize = "immediate"
): TriggerPayload => ({ kind: "note", instrument: 0, velocity: 0.9, quantize, ...extra });

const drumTrig = (pad: number, velocity = 0.95): TriggerPayload => ({
  kind: "drum",
  pad,
  velocity,
  quantize: "immediate",
});

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function makeEngine(sr = 12000, text = POLY_PROJECT): Ensemble {
  const engine = new Ensemble(sr);
  engine.set(prepare(blankRack(), readDocument(text)).g);
  return engine;
}

function render(engine: Ensemble, samples: number): Float32Array {
  const l = new Float32Array(samples);
  engine.render(l, new Float32Array(samples));
  return l;
}

function heldPitches(engine: Ensemble, inst = 0, source?: string): number[] {
  const pool = engine.parts[inst].events.pool as Array<{
    state: string;
    source: string;
    pitch: number;
  }>;
  return pool
    .filter((v) => v.state === "held" && (!source || v.source === source))
    .map((v) => v.pitch)
    .sort((a, b) => a - b);
}

function findFirstTriggerSample(engine: Ensemble, maxSamples: number): number {
  const l = new Float32Array(1);
  const r = new Float32Array(1);
  for (let i = 0; i < maxSamples; i++) {
    engine.render(l, r);
    if (heldPitches(engine, 0, "trigger").length > 0) return i;
  }
  return -1;
}

test("setKey remaps score notes from C Major to C Phrygian at bar boundary and null restores", () => {
  const sr = 12000;
  const engine = makeEngine(sr);
  engine.running = true;

  render(engine, 64);
  expect(heldPitches(engine, 0, "score")).toEqual([64]);

  engine.transitions.queueMusical(engine, [
    { kind: "key", key: { root: 0, scale: "Phrygian" }, quantize: "bar" },
  ]);
  render(engine, sr / 2);
  expect(heldPitches(engine, 0, "score")).toEqual([62]);
  render(engine, sr * 1.5);
  expect(heldPitches(engine, 0, "score")).toEqual([63]);
  render(engine, sr / 2);
  expect(heldPitches(engine, 0, "score")).toEqual([61]);

  engine.transitions.queueMusical(engine, [{ kind: "key", key: null, quantize: "bar" }]);
  render(engine, sr * 1.5);
  expect(heldPitches(engine, 0, "score")).toEqual([64]);
});

test("setKey + setTranspose compose, instNotes swap uses fresh sourceKey, and voice-count swap preserves overrides", () => {
  const engine = makeEngine(12000);
  engine.running = true;
  engine.transitions.queueMusical(engine, [
    { kind: "key", key: { root: 0, scale: "Phrygian" }, quantize: "immediate" },
    { kind: "transpose", semitones: 2, quantize: "immediate" },
  ]);
  render(engine, 64);
  expect(heldPitches(engine, 0, "score")).toEqual([65]); // E4 -> Eb4 -> +2 = F4

  // instNotes swap to D Dorian with F4 (deg 2): active keyMap reads new sourceKey -> C Phrygian deg 2 (Eb4 = 63)
  engine.transitions.queueMusical(engine, [
    { kind: "transpose", semitones: 0, quantize: "immediate" },
  ]);
  engine.transitions.queueSwap(engine, {
    scope: "inst0",
    fade: 0,
    quantize: "immediate",
    instNotes: { notes: [[0, 65, 8, 0.8]], key: { root: 2, scale: "Dorian" } },
  });
  engine.bar = 0;
  engine.pos[0] = 0;
  engine.parts[0].events.restart = true;
  render(engine, 64);
  expect(heldPitches(engine, 0, "score")).toEqual([63]);

  // Patch swap changing Voices 4 -> Voices 1 preserves keyMap and transpose
  engine.transitions.queueMusical(engine, [
    { kind: "transpose", semitones: 1, quantize: "immediate" },
  ]);
  const mono = prepare(blankRack(), readDocument(MONO_PATCH)).g;
  const monoPatch = extractInstrument(mono, 0);
  const nextSession = structuredClone(engine.g);
  replaceInstrument(nextSession, 0, monoPatch);
  const deltaProgs = compileSession(nextSession, 12000, engine.programs);
  engine.transitions.queueSwap(engine, {
    scope: "inst0",
    fade: 0,
    quantize: "immediate",
    instPatch: monoPatch,
    programs: { inst0: deltaProgs.inst0 },
  });
  expect(engine.parts[0].events.pool).toHaveLength(1);
  expect(engine.parts[0].events.keyMap?.to).toEqual({ root: 0, scale: "Phrygian" });
  expect(engine.parts[0].events.transpose).toBe(1);

  // Project swap resets keyMap and transpose
  const fresh = prepare(blankRack(), readDocument(POLY_PROJECT)).g;
  engine.transitions.queueSwap(engine, {
    scope: "project",
    fade: 0,
    quantize: "immediate",
    g: fresh,
  });
  expect(engine.parts[0].events.keyMap).toBeNull();
  expect(engine.parts[0].events.transpose).toBe(0);
});

test("degree chord survives bar wrap, pitch trigger honors inKey + fractional transpose, and bar key+trigger agree", () => {
  const sr = 12000;
  const engine = makeEngine(sr);
  engine.running = true;
  engine.transitions.queueMusical(engine, [
    { kind: "key", key: { root: 0, scale: "Phrygian" }, quantize: "immediate" },
    { kind: "transpose", semitones: 2, quantize: "immediate" },
  ]);
  render(engine, sr * 2 - 1200);
  engine.transitions.queueTriggers(engine, [
    noteTrig({ degrees: [0, 2, 4, Number.NaN], octave: 4, durationSec: 0.3 }),
  ]);
  render(engine, 64);
  expect(heldPitches(engine, 0, "trigger")).toEqual([62, 65, 69]);
  render(engine, 1600);
  expect(engine.bar).toBe(1);
  expect(heldPitches(engine, 0, "trigger")).toEqual([62, 65, 69]);
  render(engine, 2400);
  expect(heldPitches(engine, 0, "trigger")).toEqual([]);

  const e2 = makeEngine(sr);
  e2.running = true;
  e2.transitions.queueMusical(e2, [{ kind: "transpose", semitones: 0.5, quantize: "immediate" }]);
  e2.transitions.queueTriggers(e2, [noteTrig({ pitches: [66.5], inKey: true, durationSec: 0.1 })]);
  render(e2, 32);
  expect(heldPitches(e2, 0, "trigger")).toEqual([65.5]);
  render(e2, 2000);
  e2.transitions.queueTriggers(e2, [noteTrig({ pitches: [66], inKey: false, durationSec: 0.1 })]);
  render(e2, 32);
  expect(heldPitches(e2, 0, "trigger")).toEqual([66]);

  const e3 = makeEngine(sr);
  e3.running = true;
  render(e3, 128);
  e3.transitions.queueMusical(e3, [
    { kind: "key", key: { root: 0, scale: "Phrygian" }, quantize: "bar" },
  ]);
  e3.transitions.queueTriggers(e3, [noteTrig({ degrees: [1, 2] }, "bar")]);
  render(e3, sr * 2);
  expect(heldPitches(e3, 0, "trigger")).toEqual([61, 63]);
});

test("per-instrument setKey + microtonal Hijaz trigger on slot 1 with durationSixteenths", () => {
  const sr = 12000;
  const engine = makeEngine(sr, TWO_INST_PROJECT);
  engine.running = true;
  engine.transitions.queueMusical(engine, [
    { kind: "key", instrument: 1, key: { root: 0, scale: "Hijaz" }, quantize: "immediate" },
  ]);
  expect(engine.parts[0].events.keyMap).toBeNull();
  engine.transitions.queueTriggers(engine, [
    noteTrig({ instrument: 1, degrees: [1, 2], octave: 4, durationSixteenths: 2 }),
  ]);
  render(engine, 64);
  expect(heldPitches(engine, 1, "trigger")).toEqual([61.25, 63.75]);
  render(engine, sr / 4 + 64);
  expect(heldPitches(engine, 1, "trigger")).toEqual([]);
});

test("quantizes 1/16, 1/8, and beat triggers to exact sample positions and respects swing", () => {
  const sr = 12000;
  const sixteenth = sr / 8;
  const measure = (q: "1/16" | "1/8" | "beat", swing?: { amount: number; feel: string }) => {
    const engine = makeEngine(sr);
    if (swing) {
      engine.g.swing = swing;
      engine.set(engine.g);
    }
    engine.running = true;
    engine.transitions.queueTriggers(engine, [noteTrig({ degrees: [0] }, q)]);
    return findFirstTriggerSample(engine, sixteenth * 5);
  };
  const hit16 = measure("1/16");
  expect(Math.abs(hit16 - sixteenth)).toBeLessThanOrEqual(2);
  expect(Math.abs(measure("1/8") - sixteenth * 2)).toBeLessThanOrEqual(2);
  expect(Math.abs(measure("beat") - sixteenth * 4)).toBeLessThanOrEqual(2);
  const hitSwung = measure("1/16", { amount: 100, feel: "16th swing" });
  expect(hitSwung).toBeGreaterThan(hit16 + 400);
  expect(Math.abs(hitSwung - Math.round((sixteenth * 4) / 3))).toBeLessThanOrEqual(3);
});

test("triggers built-in drums and modular kit pads with default pitch 36 and choke groups", () => {
  const sr = 12000;
  const g = prepare(blankRack(), readDocument(POLY_PROJECT)).g;
  g.notes[0] = [];
  const builtIn = new Ensemble(sr);
  builtIn.set(g);
  builtIn.running = true;
  expect(rms(render(builtIn, 1024))).toBeLessThan(1e-4);
  builtIn.transitions.queueTriggers(builtIn, [drumTrig(0, 0.9)]);
  expect(rms(render(builtIn, 2048))).toBeGreaterThan(0.05);

  const modBase = bloom();
  ensureKit(modBase);
  const mod = new Ensemble(sr);
  mod.set(prepare(modBase, readDocument(MODULAR_KIT_PROJECT)).g);
  mod.running = true;
  expect(rms(render(mod, 1024))).toBeLessThan(1e-4);

  mod.transitions.queueTriggers(mod, [drumTrig(1)]);
  expect(rms(render(mod, 512))).toBeGreaterThan(0.01);
  expect(mod.kit[1].event.pitch).toBe(36);
  expect(mod.kit[1].choked).toBe(false);

  mod.transitions.queueTriggers(mod, [drumTrig(2)]);
  render(mod, 128);
  expect(mod.kit[1].choked).toBe(true);
  expect(mod.kit[2].choked).toBe(false);

  mod.running = false;
  render(mod, sr * 2);
  expect(rms(render(mod, 512))).toBe(0);
  mod.transitions.queueTriggers(mod, [drumTrig(0)]);
  expect(rms(render(mod, 2048))).toBeGreaterThan(0.02);
  render(mod, sr * 2);
  expect(mod.hasActiveTriggerOutput()).toBe(false);
  expect(rms(render(mod, 512))).toBe(0);
});

test("stopped immediate triggers release stale score voices, sound, sleep; stop() clears pending triggers", () => {
  const sr = 12000;
  const engine = makeEngine(sr);
  engine.transitions.queueTriggers(engine, [noteTrig({ degrees: [0] }, "beat")]);
  expect(engine.transitions.hasPendingQuantized()).toBe(false);

  engine.running = true;
  render(engine, 64);
  expect(heldPitches(engine, 0, "score")).toEqual([64]);
  engine.transitions.queueTriggers(engine, [noteTrig({ degrees: [2] }, "beat")]);
  engine.transitions.startStop(engine, 0, false);
  expect(engine.transitions.hasPendingQuantized()).toBe(false);

  engine.transitions.queueTriggers(engine, [
    noteTrig({ degrees: [0, 4], octave: 4, durationSec: 0.1 }),
  ]);
  expect(rms(render(engine, 1200))).toBeGreaterThan(0.02);
  expect(heldPitches(engine, 0, "score")).toEqual([]);
  render(engine, sr * 2);
  expect(engine.hasActiveTriggerOutput()).toBe(false);
  expect(rms(render(engine, 512))).toBe(0);
});

test("audioOnly onBar/onBeat works across 1-bar loops, seek, stop, project swap, and RackCommand triggers", () => {
  const proc = new Rack({
    processorOptions: { audioOnly: true, reportBars: true, reportBeats: true },
  });
  const msgs: Array<{ bar?: number; beat?: number; beatBar?: number }> = [];
  proc.port.postMessage = (m: { bar?: number; beat?: number; beatBar?: number }) => msgs.push(m);
  proc.receive({ g: prepare(blankRack(), readDocument(TWO_INST_PROJECT)).g, mode: 0, run: true });

  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  const step = (sec: number) => {
    const blocks = Math.ceil((proc.engine.sr * sec) / 128);
    for (let i = 0; i < blocks; i++) proc.process([], [[outL, outR]]);
  };
  step(4.1);
  expect(msgs.filter((m) => m.bar !== undefined).map((m) => m.bar)).toEqual([1, 1, 1]);
  const expectedBeats = [1, 2, 3, 4, 1, 2, 3, 4].map((b) => [b, 1]);
  expect(
    msgs
      .filter((m) => m.beat !== undefined)
      .slice(0, 8)
      .map((m) => [m.beat, m.beatBar])
  ).toEqual(expectedBeats);

  msgs.length = 0;
  proc.receive({ seek: 0 });
  proc.process([], [[outL, outR]]);
  expect(msgs).toEqual([{ bar: 1, beat: 1, beatBar: 1 }]);

  msgs.length = 0;
  proc.receive({ mode: 0, run: false, reset: false });
  proc.receive({ mode: 0, run: true, reset: false });
  proc.process([], [[outL, outR]]);
  expect(msgs).toEqual([{ bar: 1, beat: 1, beatBar: 1 }]);

  msgs.length = 0;
  const g2 = prepare(blankRack(), readDocument(POLY_PROJECT)).g;
  proc.receive({ swap: { scope: "project", fade: 0, quantize: "immediate", g: g2 } });
  proc.process([], [[outL, outR]]);
  expect(msgs).toEqual([{ bar: 1, beat: 1, beatBar: 1 }]);

  proc.receive({ triggers: [noteTrig({ degrees: [0, 2] })] });
  proc.process([], [[outL, outR]]);
  expect(heldPitches(proc.engine, 0, "trigger")).toEqual([60, 64]);
});
