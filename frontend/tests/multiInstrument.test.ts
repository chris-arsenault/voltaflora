import { expect, test } from "vitest";
import { Ensemble } from "../src/engine/ensemble";
import { faderPosition } from "../src/engine/values";
import { make } from "../src/modules/modules";
import { addSend, strips, mixer, verify } from "../src/library/sketch";
import { bloom } from "./fixtures/presets";
import {
  addInstrument,
  duplicateInstrument,
  extractInstrument,
  getVariationSlot,
  instrumentAt,
  instrumentCount,
  removeInstrument,
  replaceInstrument,
  setVariationSlot,
  type VariationSlot,
} from "../src/library/multiInstrument";
import { checkProject } from "../src/documents/validation";
import { documentOf, prepare } from "../src/documents/documents";
import { describe, readDocument } from "../src/documents/recipe";
import {
  agentTextToDocument,
  decodeGzippedAgentText,
  documentToAgentText,
  encodeGzippedAgentText,
} from "../src/documents/agentGzip";
import { placePattern, removeBar } from "../src/views/patternStrip";
import { numberAt } from "../src/sequencing/patterns";
import { midi, readMidi } from "../src/sequencing/midi";

function rmsEnergy(left: Float32Array, right: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < left.length; i++) {
    sum += left[i] * left[i] + right[i] * right[i];
  }
  return Math.sqrt(sum / (2 * left.length));
}

function channelRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

test("supports 1..4 instruments, rejects 5th, and renders concurrent polyphony with matching pan laws", () => {
  const g = bloom();
  expect(instrumentCount(g)).toBe(1);
  addInstrument(g);
  addInstrument(g);
  addInstrument(g);
  expect(instrumentCount(g)).toBe(4);
  expect(() => addInstrument(g)).toThrow(/four instruments/i);
  verify(g);
  checkProject(g);

  // Put sustained chord on Instrument 2 only, silence Instrument 1 notes
  g.notes[0] = [];
  const inst2 = instrumentAt(g, 1);
  inst2.patterns = {
    order: [1],
    bank: {
      1: [
        [0, 60, 8, 0.85, { id: "n1" }],
        [0, 64, 8, 0.8, { id: "n2" }],
      ],
    },
  };
  checkProject(g);

  // Pan Instrument 2 hard right and verify left is silent while right sounds (Send A = 0)
  const stripNode = strips(g);
  stripNode.p.Inst2Pan = 1;
  stripNode.p.Inst2SendA = 0;

  const engine = new Ensemble(24000);
  engine.set(g);
  engine.running = true;
  const left = new Float32Array(4000);
  const right = new Float32Array(4000);
  engine.render(left, right);

  expect(channelRms(left)).toBeLessThan(1e-6);
  expect(channelRms(right)).toBeGreaterThan(0.01);
});

test("post-fader Mute and Solo gate dry and send feeds while letting shared send tails ring out", () => {
  const g = bloom();
  addSend(g, 0, "reverb", "B");
  addInstrument(g);

  g.notes[0] = [[0, 60, 16, 0.9, { id: "m1" }]];
  const inst2 = instrumentAt(g, 1);
  inst2.patterns = { order: [1], bank: { 1: [[0, 72, 16, 0.9, { id: "m2" }]] } };
  checkProject(g);

  const stripNode = strips(g);
  stripNode.p.MainSendA = 0;
  stripNode.p.MainSendB = 0.85;
  stripNode.p.Inst2SendA = 0;
  stripNode.p.Inst2SendB = 0;

  const engine = new Ensemble(24000);
  engine.set(g);
  engine.running = true;

  // Render 4000 samples with Instrument 1 feeding Send B reverb
  const warmL = new Float32Array(4000);
  const warmR = new Float32Array(4000);
  engine.render(warmL, warmR);
  expect(rmsEnergy(warmL, warmR)).toBeGreaterThan(0.02);

  // Mute Instrument 1 and Instrument 2 simultaneously: reverb tail on Send B still rings out!
  g.muted = true;
  inst2.muted = true;
  const tailL = new Float32Array(2000);
  const tailR = new Float32Array(2000);
  engine.render(tailL, tailR);
  expect(rmsEnergy(tailL, tailR)).toBeGreaterThan(0.0005);

  // Solo Instrument 2 while Instrument 1 is unmuted: only Instrument 2 feeds dry output
  g.muted = false;
  inst2.muted = false;
  inst2.solo = true;
  stripNode.p.Inst2Pan = 0; // Hard left
  stripNode.p.MainPan = 1; // Hard right
  const fresh = new Ensemble(24000);
  fresh.set(g);
  fresh.running = true;
  const soloL = new Float32Array(3000);
  const soloR = new Float32Array(3000);
  fresh.render(soloL, soloR);
  expect(channelRms(soloL)).toBeGreaterThan(0.01);
  expect(channelRms(soloR)).toBeLessThan(1e-6);
});

test("publishes inst2Held..inst4Held cross-instrument note signals alongside mainHeld", () => {
  const g = bloom();
  addInstrument(g);
  g.notes[0] = [];

  // Instrument 2 plays pitch 67 (G4); Instrument 1 oscillator tracks inst2Held.Pitch & inst2Held.Gate
  const inst2 = instrumentAt(g, 1);
  inst2.patterns = { order: [1], bank: { 1: [[0, 67, 12, 0.9, { id: "lead2" }]] } };

  g.wires = g.wires.map(([src, dst]) => {
    if (src === "note.Pitch") return ["inst2Held.Pitch", dst];
    if (src === "note.Gate") return ["inst2Held.Gate", dst];
    return [src, dst];
  });
  strips(g).p.Inst2Vol = 0;
  strips(g).p.MainSendA = 0;
  checkProject(g);

  const engine = new Ensemble(24000);
  engine.set(g);
  engine.running = true;
  const left = new Float32Array(3000);
  const right = new Float32Array(3000);
  engine.render(left, right);

  expect(engine.clock.bank["inst2Held.Pitch"].v).toBe(67);
  expect(engine.clock.bank["inst2Held.Gate"].v).toBe(1);
  expect(rmsEnergy(left, right)).toBeGreaterThan(0.01);
});

test("Scratchpad mode=1 solo-auditions the focused instrument with session scratchpad notes", () => {
  const g = bloom();
  addInstrument(g);
  g.notes[0] = [];
  g.notes[1] = [[0, 62, 8, 0.85, { id: "sc1" }]];
  strips(g).p.MainPan = 0; // Hard left
  strips(g).p.Inst2Pan = 1; // Hard right
  strips(g).p.MainSendA = 0;
  strips(g).p.Inst2SendA = 0;
  checkProject(g);

  const scratch = new Ensemble(24000);
  scratch.mode = 1;
  scratch.scratchInstrument = 1;
  scratch.set(g);
  scratch.running = true;

  const left = new Float32Array(3000);
  const right = new Float32Array(3000);
  scratch.render(left, right);

  // Focused Instrument 2 is panned hard right; Instrument 1 (hard left) must stay silent
  expect(channelRms(left)).toBeLessThan(1e-6);
  expect(channelRms(right)).toBeGreaterThan(0.01);
});

test("loading patch, toggling A/B banks, and deleting slot 0 preserve compositional sends and surviving strips", () => {
  const g = bloom();
  const rootSlot: VariationSlot = { bank: "A", alternate: null };
  addSend(g, 0.25, "reverb", "B");
  duplicateInstrument(g, 0, rootSlot);
  addInstrument(g);
  expect(instrumentCount(g)).toBe(3);

  // Customize Inst 2 & Inst 3 mixer strips and cross-wire Inst 3 to inst2Held.Pitch
  const stripNode = strips(g);
  const customInst2Vol = faderPosition(0.42);
  stripNode.p.Inst2Vol = customInst2Vol;
  stripNode.p.Inst2Pan = 0.25;
  stripNode.p.Inst2SendB = 0.6;
  stripNode.p.DrumsVol = faderPosition(0.73);

  const inst3 = instrumentAt(g, 2);
  inst3.wires = inst3.wires.map(([s, d]) => (s === "note.Pitch" ? ["inst2Held.Pitch", d] : [s, d]));

  // Load a pure single-oscillator patch into slot 0: Send A & Send B must remain untouched
  const minimal = extractInstrument(g, 2);
  minimal.name = "Minimal";
  minimal.nodes = [make("osc"), make("vca"), make("instout", "instout")];
  minimal.wires = [
    ["note.Pitch", "osc.Pitch"],
    ["osc.Out", "vca.In"],
    ["vca.Out", "instout.In"],
  ];
  minimal.mods = [];
  replaceInstrument(g, 0, minimal);
  verify(g);
  expect(g.name).toBe("Minimal");
  expect(mixer(g).channels).toEqual(["Main", "Inst2", "Inst3", "Drums", "A", "B"]);
  expect(stripNode.p.DrumsVol).toBeCloseTo(faderPosition(0.73), 12);

  // Store per-instrument Bank B alternate on slot 1
  setVariationSlot(g, 1, { bank: "B", alternate: minimal }, rootSlot);
  expect(getVariationSlot(g, 1, rootSlot).bank).toBe("B");

  // Delete Instrument 1 (slot 0)! Former slot 1 promotes to Main, slot 2 shifts to Inst2
  const nextIdx = removeInstrument(g, 0, rootSlot);
  expect(nextIdx).toBe(0);
  expect(instrumentCount(g)).toBe(2);
  verify(g);
  checkProject(g);

  expect(g.name).toBe("Daybreak copy");
  expect(rootSlot.bank).toBe("B");
  expect(rootSlot.alternate?.name).toBe("Minimal");
  expect(strips(g).p.MainVol).toBeCloseTo(customInst2Vol, 12);
  expect(strips(g).p.MainPan).toBeCloseTo(0.25, 12);
  expect(strips(g).p.MainSendB).toBeCloseTo(0.6, 12);
  expect(strips(g).p.DrumsVol).toBeCloseTo(faderPosition(0.73), 12);
  expect(mixer(g).channels).toEqual(["Main", "Inst2", "Drums", "A", "B"]);
  // Former inst2Held.Pitch reference on former slot 2 must remap to mainHeld.Pitch!
  expect(instrumentAt(g, 1).wires).toContainEqual(["mainHeld.Pitch", "osc.Pitch"]);

  // Delete remaining extra instrument -> back to N=1 with no extra sources field
  removeInstrument(g, 1, rootSlot);
  expect(instrumentCount(g)).toBe(1);
  expect(strips(g).sources).toBeUndefined();
  verify(g);
});

test("multi-row pattern strip pads rests, splices columns across all rows, and trims trailing empty bars", () => {
  const g = bloom();
  addInstrument(g);
  addInstrument(g);

  // Extending bar 4 on Instrument 2 pads Instrument 1, Instrument 3, and Drums with rests
  placePattern(g, 3, 2, 1);
  expect(g.bars).toBe(4);
  expect(numberAt(instrumentAt(g, 1), 3)).toBe(2);
  expect(numberAt(instrumentAt(g, 0), 3)).toBe(0);
  expect(numberAt(instrumentAt(g, 2), 3)).toBe(0);

  // Put pattern 1 on Instrument 3 at bar 3, then clear Instrument 2 at bar 4 -> shrinks to 3 bars, NOT 1
  placePattern(g, 2, 1, 2);
  placePattern(g, 3, 0, 1);
  expect(g.bars).toBe(3);
  expect(numberAt(instrumentAt(g, 2), 2)).toBe(1);

  // Removing bar 2 shifts bar 3 into bar 2 across all instrument rows
  removeBar(g, 1);
  expect(g.bars).toBe(2);
  expect(numberAt(instrumentAt(g, 2), 1)).toBe(1);
});

test("round-trips 3-instrument project across JSON, Agent Text, and #v1. binary share hash", async () => {
  const g = bloom();
  const rootSlot: VariationSlot = { bank: "A", alternate: null };
  addInstrument(g);
  duplicateInstrument(g, 1, rootSlot);

  const inst2 = instrumentAt(g, 1);
  inst2.name = inst2.label = "Sub Bass";
  inst2.patterns = { order: [1], bank: { 1: [[0, 36, 8, 0.9, { id: "sb1" }]] } };

  const alt2 = extractInstrument(g, 1);
  alt2.name = alt2.label = "Acid Sub";
  setVariationSlot(g, 1, { bank: "B", alternate: alt2 }, rootSlot);

  const inst3 = instrumentAt(g, 2);
  inst3.name = inst3.label = "Shimmer";
  inst3.mods.push({ src: "inst2Held.Pitch", dest: "filter.Cutoff", depth: 0.4, curve: 1 });
  strips(g).p.Inst2Pan = 0.25;
  strips(g).p.Inst3SendA = 0.5;
  checkProject(g);

  // 1. JSON round-trip
  const jsonDoc = documentOf(g, "project", "Trio Study", null, "A");
  const fromJson = prepare(bloom(), readDocument(JSON.stringify(jsonDoc))).g;
  expect(instrumentCount(fromJson)).toBe(3);
  expect(instrumentAt(fromJson, 1).name).toBe("Sub Bass");
  expect(getVariationSlot(fromJson, 1, rootSlot).bank).toBe("B");
  expect(getVariationSlot(fromJson, 1, rootSlot).alternate?.name).toBe("Acid Sub");
  expect(instrumentAt(fromJson, 2).mods).toContainEqual(
    expect.objectContaining({ src: "inst2Held.Pitch", dest: "filter.Cutoff" })
  );
  expect(strips(fromJson).p.Inst2Pan).toBeCloseTo(0.25, 3);

  // 2. Agent Text round-trip
  const text = describe(g, "project", "Trio Study", null, "A");
  expect(text).toContain("Instruments 3");
  expect(text).toContain('Instrument 2 "Sub Bass"');
  expect(text).toContain("Instrument 2 notes");
  const fromText = prepare(bloom(), readDocument(text)).g;
  expect(instrumentCount(fromText)).toBe(3);
  expect(instrumentAt(fromText, 1).notes[0][0][1]).toBe(36);
  expect(getVariationSlot(fromText, 1, rootSlot).alternate?.name).toBe("Acid Sub");

  // 3. Gzipped agent text round-trip
  const gz = await encodeGzippedAgentText(documentToAgentText(jsonDoc as Record<string, unknown>));
  const decoded = agentTextToDocument(await decodeGzippedAgentText(gz));
  const fromShare = prepare(bloom(), decoded).g;
  expect(instrumentCount(fromShare)).toBe(3);
  expect(instrumentAt(fromShare, 1).name).toBe("Sub Bass");
  expect(getVariationSlot(fromShare, 1, rootSlot).bank).toBe("B");
  expect(instrumentAt(fromShare, 2).mods).toContainEqual(
    expect.objectContaining({ src: "inst2Held.Pitch" })
  );
});

test("auto-creates slots on multi-row Sequence import, isolates Patch/Notes slot loads, and exports Format 1 MIDI", () => {
  const src = bloom();
  addInstrument(src);
  instrumentAt(src, 1).patterns = {
    order: [1],
    bank: { 1: [[4, 81, 4, 0.8, { id: "b1" }]] },
  };
  checkProject(src);

  // Importing a 2-row Sequence into a 1-instrument session auto-creates Instrument 2
  const sketchDoc = documentOf(src, "sketch", "Two-Part Riff");
  const target = bloom();
  addSend(target, 0.3, "reverb", "B");
  const withSeq = prepare(target, sketchDoc).g;
  expect(instrumentCount(withSeq)).toBe(2);
  expect(instrumentAt(withSeq, 1).notes[0][0][1]).toBe(81);
  expect(mixer(withSeq).channels).toContain("B");

  // Loading a legacy full-rack Patch into Instrument 2 preserves Send B and Instrument 1
  const legacyPatch = documentOf(bloom(), "patch", "Lead Copy");
  const withPatch = prepare(withSeq, legacyPatch, null, "A", null, 1).g;
  expect(instrumentAt(withPatch, 1).name).toBe("Lead Copy");
  expect(mixer(withPatch).channels).toEqual(["Main", "Inst2", "Drums", "A", "B"]);

  // Multi-instrument MIDI exports SMF Format 1 (bytes 8..9 = 0, 1) and honors Mute
  const smf1 = midi(withPatch);
  expect(smf1[9]).toBe(1);
  expect(smf1[11]).toBe(2);
  expect(readMidi(smf1.buffer).some((n) => n[1] === 81)).toBe(true);

  withPatch.layers[0].muted = true;
  const mutedMidi = midi(withPatch);
  expect(mutedMidi[11]).toBe(1);
  expect(readMidi(mutedMidi.buffer).some((n) => n[1] === 81)).toBe(false);
});
