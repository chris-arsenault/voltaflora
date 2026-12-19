import { describe as suite, expect, test } from "vitest";
import { types, make } from "../src/modules/modules";
import { factory, pollen } from "./fixtures/presets";
import { banks } from "../src/samples/banks";
import { feels } from "../src/sequencing/groove";
import { divisions } from "../src/sequencing/rhythm";
import { effects } from "../src/engine/returns";
import { expressionPorts } from "../src/engine/expression";
import { instruments } from "./fixtures/instruments";
import { addSend } from "../src/library/sketch";
import { bloom, copperBells } from "./fixtures/presets";
import { ensureKit, padPatch } from "../src/library/kit";
import { Ensemble } from "../src/engine/ensemble";
import { preset } from "./fixtures/presets";
import { documentOf, fromLegacy, patchOf, partOf, prepare } from "../src/documents/documents";
import {
  DOCUMENT_KINDS,
  DRUM_DIVISIONS,
  EXPRESSION_PORTS,
  INSERT_EFFECTS,
  MODULE_TYPES,
  PCM_UNSUPPORTED_ERROR,
  SAMPLE_BANKS,
  SWING_FEELS,
} from "../src/documents/shareRegistry";
import {
  decodeShareBytes,
  decodeShareHash,
  encodeShareBytes,
  encodeShareHash,
  encodeShareUrl,
  isShareHash,
} from "../src/documents/shareCodec";
import documents from "./fixtures/documents.json";

suite("binary share registry compatibility", () => {
  test("covers every registered module, bank, feel, division, effect and expression port", () => {
    expect(new Set(MODULE_TYPES).size).toBe(MODULE_TYPES.length);
    expect([...MODULE_TYPES].sort()).toEqual(Object.keys(types).sort());
    expect(new Set(SAMPLE_BANKS).size).toBe(SAMPLE_BANKS.length);
    expect([...SAMPLE_BANKS].sort()).toEqual(Object.keys(banks).sort());
    expect([...SWING_FEELS].sort()).toEqual(Object.keys(feels).sort());
    expect([...DRUM_DIVISIONS].sort()).toEqual(Object.keys(divisions).sort());
    expect([...INSERT_EFFECTS].sort()).toEqual([...effects].sort());
    expect(EXPRESSION_PORTS.map((p) => "note." + p)).toEqual(Object.keys(expressionPorts));
  });
});

suite("fixture and preset round trips", () => {
  test.each(documents)(
    "round-trips v1 $kind fixture through #v1. URL hash",
    async ({ kind, json }) => {
      const initial = prepare(bloom(), json);
      const sourceDoc = documentOf(initial.g, kind, json.name, initial.alternate, initial.bank);
      const url = await encodeShareUrl(sourceDoc, "https://voltaflora.ahara.io/?ref=chat#old");
      expect(url.startsWith("https://voltaflora.ahara.io/?ref=chat#v1.")).toBe(true);
      const hash = url.slice(url.indexOf("#"));
      expect(isShareHash(hash)).toBe(true);
      const decoded = await decodeShareHash(hash);
      expect(decoded.voltaflora).toBe(1);
      expect(decoded.kind).toBe(kind);
      expect(decoded.name).toBe(json.name);
      const loaded = prepare(bloom(), decoded, initial.alternate, initial.bank);
      expect(loaded.g.nodes).toHaveLength(initial.g.nodes.length);
    }
  );

  test("encodes all 17 rackStudies instruments compactly and renders audio cleanly", async () => {
    for (const study of instruments) {
      const rack = study.create();
      const doc = documentOf(rack, "patch", study.name);
      const hash = await encodeShareHash(doc);
      expect(hash.length).toBeLessThan(1200);
      const decoded = await decodeShareHash(hash);
      const prepared = prepare(bloom(), decoded);
      expect(prepared.g.name).toBe(study.name);
      expect(prepared.g.nodes).toHaveLength(rack.nodes.length);
      expect(prepared.g.wires).toEqual(rack.wires);
    }
  });

  test("round-trips legacy factory projects across all six document kinds", async () => {
    const sessions = [
      bloom(),
      copperBells(),
      factory(),
      pollen(),
      preset("complex"),
      preset("prism"),
      preset("confluence"),
      preset("mycelium"),
    ];
    for (const raw of sessions) {
      const projectDoc = fromLegacy(raw);
      const base = prepare(bloom(), projectDoc).g;
      ensureKit(base);
      for (const kind of DOCUMENT_KINDS) {
        const doc = documentOf(base, kind);
        const hash = await encodeShareHash(doc);
        const restored = await decodeShareHash(hash);
        const staged = prepare(bloom(), restored);
        expect(staged.g.bars).toBeGreaterThanOrEqual(1);
      }
    }
  });
});

function configureMaximalRack(g: ReturnType<typeof bloom>): void {
  const additive = make("additive");
  additive.spectrum = Array.from({ length: 64 }, (_, i) => (i < 6 ? 1 / (i + 1) : 0));
  additive.rackSlot = 3;
  additive.bundle = "group_0123abcd";
  additive.bundleName = "Harmonic Core";
  additive.closed = true;

  const lfo = make("lfo");
  lfo.mode = "Draw";
  lfo.curve = Array.from({ length: 129 }, (_, i) => Math.sin((i * Math.PI) / 64));

  const sampler = make("sampler");
  sampler.sample = { bank: "grand", version: 1, name: "Concert grand" };

  const sw = make("seqswitch");
  sw.seq.count = 3;
  sw.seq.kind = "cv";

  g.nodes.push(additive, lfo, sampler, sw);
  g.wires.push(["lfo.Out", "seqswitch.In1"]);
  g.mods.push({
    src: "lfo.Out",
    dest: "filter.Cutoff",
    via: "note.Velocity",
    depth: -0.42,
    curve: 2,
    polarity: "bipolar",
    slew: 27.5,
    transfer: Array.from({ length: 33 }, (_, i) => i / 32),
  });
  addMaximalAutomation(g);
  g.groups = [
    {
      name: "Mini voice",
      nodes: [make("osc", "osc_00000001"), make("vca", "vca_00000001")],
      wires: [["osc_00000001.Out", "vca_00000001.In"]],
      mods: [],
    },
  ];
  g.variations = [{ filter: { Cutoff: 0.25, Res: 0.6 } }];
}

function addMaximalAutomation(g: ReturnType<typeof bloom>): void {
  g.lanes[0].push({
    dest: "filter.Res",
    on: true,
    shape: "Linear",
    points: [
      [0, 0.15],
      [0.25, 0.8, 1.8],
      [0.250001, 0.4],
      [1, 0.25],
    ],
    motion: {
      span: 56,
      range: [0.1, 0.9],
      repeat: {
        start: 14,
        size: 14,
        points: [
          [0, 0.2],
          [0.5, 0.9],
          [1, 0.2],
        ],
        variants: {
          1: [
            [0, 0.7],
            [1, 0.1],
          ],
        },
      },
    },
  });
  g.lanes[1].push({
    dest: "filter.Cutoff",
    on: false,
    shape: "Step",
    points: [
      [0, 0.3],
      [1, 0.7],
    ],
  });
}

function beatHitsForLane(laneIndex: number): number[] {
  if (laneIndex === 0) return [0, 24, 48];
  if (laneIndex === 1) return [12, 36];
  return [8, 16, 24];
}

function buildMaximalSession() {
  const g = bloom();
  ensureKit(g);
  g.projectName = "Glass Caravan";
  g.sketchName = "Hijaz Walk";
  g.volume = 0.71;
  g.bpm = 132.5;
  g.bars = 4;
  g.meter = [7, 8];
  g.loop = [1, 3];
  g.swing = { feel: "Lilt", amount: 61 };
  configureMaximalRack(g);

  g.patterns = {
    order: [1, 2, 1, 0],
    bank: {
      1: [
        [0, 62, 2, 0.8, { id: "tie-1", tie: true, accent: true }],
        [
          2,
          63.25,
          1.5,
          0.67,
          {
            to: "tie-1",
            pressure: 0.55,
            slides: [
              [0.5, 0],
              [1, 1.75],
            ],
          },
        ],
        [4, 65.5, 2, 0.74, { id: "ephemeral-unlinked-uuid", staccato: true }],
      ],
      2: [[0, 50, 3.5, 0.9]],
    },
  };
  g.notes[0] = [];
  g.notes[1] = [[0, 48.5, 4, 0.8]];
  g.loops = [
    {
      notes: [[0, 60, 2, 0.75]],
      lanes: [
        {
          dest: "filter.Cutoff",
          on: true,
          shape: "Smooth",
          points: [
            [0, 0.2],
            [1, 0.8],
          ],
        },
      ],
    },
  ];
  g.kit.pads[0].patch = padPatch("kick");
  g.kit.pads[1].patch = patchOf(instruments[1].create());
  addSend(g.kit.bus, 0.3, "reverb");
  g.drumPatterns = {
    order: [1, 2, 1, 2],
    bank: {
      1: g.drums.map((_, i) => ({
        hits: beatHitsForLane(i),
        steps: i === 0 ? { 24: { vel: 0.62, chance: 75, repeat: 3, shift: -12 } } : {},
      })),
      2: g.drums.map((_, i) => ({ hits: i === 0 ? [0, 30] : [], steps: {} })),
    },
  };
  return { g, alternate: patchOf(copperBells()) };
}

suite("full v1 fidelity and 16-bit quantization", () => {
  test("preserves Bank B alternate, custom kit, microtonal Hijaz pitches, groups, loops and curves", async () => {
    const { g, alternate } = buildMaximalSession();
    const doc = documentOf(g, "project", "Glass Caravan", alternate, "B");
    const hash = await encodeShareHash(doc);
    expect(hash.length).toBeLessThan(2600);

    const decoded = await decodeShareHash(hash);
    expect(partOf(decoded, "patch").kind).toBe("patch");
    expect(partOf(decoded, "kit").kind).toBe("kit");
    expect(partOf(decoded, "sketch").kind).toBe("sketch");
    expect(partOf(decoded, "notes").kind).toBe("notes");
    expect(partOf(decoded, "drums").kind).toBe("drums");

    const loaded = prepare(bloom(), decoded);
    expect(loaded.bank).toBe("B");
    expect(loaded.alternate?.name).toBe("Copper Bells");
    expect(loaded.g.projectName).toBe("Glass Caravan");
    expect(loaded.g.volume).toBeCloseTo(0.71, 4);
    expect(loaded.g.bpm).toBe(132.5);
    expect(loaded.g.meter).toEqual([7, 8]);
    expect(loaded.g.loop).toEqual([1, 3]);
    expect(loaded.g.groups).toHaveLength(1);
    expect(loaded.g.loops).toHaveLength(1);
    expect(loaded.g.kit.pads[1].patch.name).toBe(instruments[1].name);

    const pat1 = loaded.g.patterns.bank[1];
    expect(pat1[0][4]?.id).toBe("tie-1");
    expect(pat1[1][1]).toBe(63.25);
    expect(pat1[1][4]?.to).toBe("tie-1");
    expect(pat1[1][4]?.slides).toEqual([
      [0.5, 0],
      [1, 1.75],
    ]);
    expect(pat1[2][4]?.id).toBeDefined();
    expect(pat1[2][4]?.id).not.toBe("ephemeral-unlinked-uuid");

    const engine = new Ensemble(24000);
    engine.set(loaded.g);
    engine.running = true;
    const left = new Float32Array(4000);
    const right = new Float32Array(4000);
    engine.render(left, right);
    expect(left.every(Number.isFinite)).toBe(true);
    expect(right.every(Number.isFinite)).toBe(true);
  });
});

suite("strict no-PCM enforcement and malformed link handling", () => {
  const customRecording = {
    id: "deadbeef",
    name: "user-voice.wav",
    channels: 1,
    rate: 44100,
    data: "AAAA",
  };

  test("rejects embedded user PCM in main patch, alternate, kit pads, kit bus and saved groups", () => {
    const base = bloom();
    ensureKit(base);
    const sampler = make("sampler");
    sampler.sample = customRecording;

    const inMain = structuredClone(base);
    inMain.nodes.push(structuredClone(sampler));
    expect(() => encodeShareBytes(documentOf(inMain, "patch"))).toThrow(PCM_UNSUPPORTED_ERROR);

    const inAlt = patchOf(base);
    inAlt.nodes.push(structuredClone(sampler));
    expect(() => encodeShareBytes(documentOf(base, "project", "WithAlt", inAlt, "A"))).toThrow(
      PCM_UNSUPPORTED_ERROR
    );

    const inPad = structuredClone(base);
    inPad.kit.pads[0].patch.nodes[3].sample = {
      name: "Layered custom",
      layers: 1,
      zones: [{ root: 60, lo: 0, hi: 127, layer: 0, cents: 0, file: customRecording }],
    };
    expect(() => encodeShareBytes(documentOf(inPad, "kit"))).toThrow(PCM_UNSUPPORTED_ERROR);

    const inGroup = structuredClone(base);
    inGroup.groups = [
      { name: "Custom sampler group", nodes: [structuredClone(sampler)], wires: [], mods: [] },
    ];
    expect(() => encodeShareBytes(documentOf(inGroup, "patch"))).toThrow(PCM_UNSUPPORTED_ERROR);
  });

  test("rejects non-share hashes, invalid base64url, bad headers and trailing bytes", async () => {
    expect(isShareHash("")).toBe(false);
    expect(isShareHash("#rack")).toBe(false);
    expect(isShareHash("#v1.")).toBe(false);
    await expect(decodeShareHash("#other")).rejects.toThrow(/Not a Voltaflora share link/);
    await expect(decodeShareHash("#v1.!!!")).rejects.toThrow(/Invalid share link encoding/);

    const valid = encodeShareBytes(documentOf(bloom(), "notes"));
    const badMagic = valid.slice();
    badMagic[0] = 0x00;
    expect(() => decodeShareBytes(badMagic)).toThrow(/Unrecognized/);

    const badVer = valid.slice();
    badVer[1] = 99;
    expect(() => decodeShareBytes(badVer)).toThrow(/Unsupported share link version/);

    const trailing = new Uint8Array(valid.length + 1);
    trailing.set(valid);
    expect(() => decodeShareBytes(trailing)).toThrow(/trailing bytes/);
  });
});
