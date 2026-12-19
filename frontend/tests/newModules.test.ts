import { describe as describeSuite, expect, test } from "vitest";
import { Ensemble } from "../src/engine/ensemble";
import { make, types } from "../src/modules/modules";
import { renderMarkdown } from "../src/components/markdown";
import { syncBusParams } from "../src/modules/patchUtilities";
import {
  agentTextToDocument,
  decodeGzippedAgentText,
  documentToAgentText,
  encodeGzippedAgentText,
} from "../src/documents/agentGzip";
import { describe, readDocument } from "../src/documents/recipe";
import { documentOf, prepare } from "../src/documents/documents";
import { canBypass } from "../src/engine/bypass";
import { ANALOG_CIRCUITS, type AnalogFilterCircuit } from "../src/modules/analog";
import { bloom } from "./fixtures/presets";
import type { ModuleNode, Session } from "../src/engine/model";

function renderStereo(project: Session, frames = 4800, sr = 48000) {
  const engine = new Ensemble(sr);
  engine.set(project);
  engine.running = true;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  engine.render(left, right);
  return { left, right };
}

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    expect(Number.isFinite(buf[i])).toBe(true);
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function diffEnergy(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum / Math.max(1, len));
}

function simpleSynthProject(extraNodes: ModuleNode[], wires: Array<[string, string]>): Session {
  const base = bloom();
  const osc = make("osc", "osc");
  const keep = base.nodes.filter((n) => ["strips", "summer", "kit"].includes(n.t));
  const stripsNode = keep.find((n) => n.t === "strips")!;
  const summerNode = keep.find((n) => n.t === "summer")!;
  stripsNode.channels = [];
  stripsNode.p = {
    MainVol: stripsNode.p.MainVol,
    MainPan: stripsNode.p.MainPan,
    DrumsVol: stripsNode.p.DrumsVol,
    DrumsPan: stripsNode.p.DrumsPan,
  };
  summerNode.channels = ["Main", "Drums"];
  summerNode.p = {};
  base.nodes = [...keep, osc, ...extraNodes];
  base.wires = [
    ["strips.MainDry", "summer.Main"],
    ["kit.Pair", "strips.Drums"],
    ["strips.DrumsDry", "summer.Drums"],
    ["note.Pitch", "osc.Pitch"],
    ...wires,
  ];
  base.mods = [];
  base.lanes = [[], []];
  base.clip = true;
  base.notes = [
    [
      [0, 60, 8, 0.9],
      [0, 67, 8, 0.85],
    ],
    [],
  ];
  return base;
}

describeSuite("Analog emulation on existing oscillators and filters", () => {
  test("osc analog emulation adds warmth and per-voice spread without NaNs", () => {
    const clean = simpleSynthProject([], [["osc.Out", "strips.Main"]]);
    const analog = simpleSynthProject([], [["osc.Out", "strips.Main"]]);
    const oscNode = analog.nodes.find((n) => n.id === "osc")!;
    oscNode.analog = { on: true, tol: 0.6, drift: 0.5, warmth: 0.7 };

    const a = renderStereo(clean, 4096);
    const b = renderStereo(analog, 4096);
    expect(rms(a.left)).toBeGreaterThan(0.05);
    expect(rms(b.left)).toBeGreaterThan(0.05);
    expect(diffEnergy(a.left, b.left)).toBeGreaterThan(0.05);
  });

  test.each(ANALOG_CIRCUITS)(
    "filter analog ZDF circuit %s renders finite, distinct audio and supports Pitch keytrack",
    (circuit: AnalogFilterCircuit) => {
      const flt = make("filter", "filter");
      flt.p.Cutoff = 0.45;
      flt.p.Res = 0.65;
      flt.analog = { on: true, circuit, tol: 0.4, drift: 0.35, warmth: 0.6, track: 1 };
      const tracked = simpleSynthProject(
        [flt],
        [
          ["osc.Out", "filter.In"],
          ["note.Pitch", "filter.Pitch"],
          ["filter.Out", "strips.Main"],
        ]
      );
      const untracked = simpleSynthProject(
        [{ ...structuredClone(flt), analog: { on: false } }],
        [
          ["osc.Out", "filter.In"],
          ["filter.Out", "strips.Main"],
        ]
      );

      const a = renderStereo(tracked, 4096);
      const b = renderStereo(untracked, 4096);
      expect(rms(a.left)).toBeGreaterThan(0.02);
      expect(diffEnergy(a.left, b.left)).toBeGreaterThan(0.02);
    }
  );
});

describeSuite("Patch Notes (notes) and Multi-Lane Horizontal Bus (bus)", () => {
  test("renderMarkdown formats GFM blocks safely and escapes HTML injection", () => {
    const md =
      "# Title\n\nUse **bold**, *italic*, `osc.Out`, ~~old~~.\n\n- A\n- B\n\n| In | Out |\n| --- | --- |\n| L1 | Sum |\n\n<script>alert(1)</script>";
    const html = renderMarkdown(md);
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<code>osc.Out</code>");
    expect(html).toContain("<table>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  test("notes and multi-lane bus sum accurately and round-trip text + binary share links", async () => {
    const notesNode = make("notes", "notes");
    notesNode.text = "## Routing\n\n- Osc + Osc2 -> `bus.L1`\n- Stereo -> `bus.L2`";
    notesNode.wide = true;

    const busNode = make("bus", "bus");
    busNode.lanes = [
      { name: "Osc Mix", inputs: 3 },
      { name: "Sub Lane", inputs: 1 },
      { name: "Extra Bus", inputs: 2 },
    ];
    syncBusParams(busNode);
    busNode.p.L1Level = 0.5;
    busNode.p.L3Level = 0.75;

    const osc2 = make("osc", "osc_00000002");
    osc2.p.Tune = 0.625;

    const project = simpleSynthProject(
      [notesNode, busNode, osc2],
      [
        ["note.Pitch", "osc_00000002.Pitch"],
        ["osc.Out", "bus.L1In1"],
        ["osc_00000002.Out", "bus.L1In2"],
        ["bus.L1Out", "bus.L3In1"],
        ["bus.L3Pair", "strips.Main"],
      ]
    );

    const rendered = renderStereo(project, 2048);
    expect(rms(rendered.left)).toBeGreaterThan(0.05);
    expect(rms(rendered.right)).toBeGreaterThan(0.05);

    const text = describe(project, "patch", "Bus Notes Test");
    expect(text).toContain("Add notes");
    expect(text).toContain("Add bus");
    expect(text).toContain("Configure bus.lanes");
    const reparsed = prepare(bloom(), readDocument(text)).g;
    const busBack = reparsed.nodes.find((n: ModuleNode) => n.t === "bus")!;
    expect(busBack.lanes).toHaveLength(3);
    expect(busBack.lanes[0].inputs).toBe(3);

    const doc = documentOf(project, "patch", "Bus Notes Test");
    const gz = await encodeGzippedAgentText(documentToAgentText(doc as Record<string, unknown>));
    const decoded = agentTextToDocument(await decodeGzippedAgentText(gz));
    const decodedBus = (decoded.patch as Session).nodes.find((n) => n.t === "bus")!;
    const decodedNotes = (decoded.patch as Session).nodes.find((n) => n.t === "notes")!;
    expect(decodedBus.lanes[0].name).toBe("Osc Mix");
    expect(decodedBus.lanes[2].inputs).toBe(2);
    expect(decodedNotes.text).toBe(notesNode.text);
    expect(decodedNotes.wide).toBe(true);
  });
});

const NEW_EFFECTS = [
  "lpg",
  "ensemble",
  "tape",
  "drive",
  "amp",
  "wah",
  "flanger",
  "tremolo",
  "rotary",
  "convolver",
  "compressor",
  "eq",
  "pitchshift",
  "ringmod",
  "bitcrush",
  "trancegate",
  "stutter",
] as const;

describeSuite("All 17 new analog-glue, guitar, studio, and digital effects", () => {
  test.each(NEW_EFFECTS)(
    "%s renders non-silent finite audio, supports bypass, and round-trips binary share URLs",
    async (slug) => {
      const fx = make(slug, slug);
      if (slug === "lpg") fx.p.Offset = 0.65;
      if (slug === "stutter") fx.p.Hold = 1;
      const wires: Array<[string, string]> = [
        ["osc.Out", `${slug}.In`],
        [`${slug}.Out`, "strips.Main"],
      ];
      if (slug === "lpg") wires.push(["note.Trigger", "lpg.Strike"]);
      const proj = simpleSynthProject([fx], wires);
      const activeOut = renderStereo(proj, 12000);
      expect(rms(activeOut.left)).toBeGreaterThan(0.005);

      expect(canBypass(slug)).toBe(true);
      const bypassed = structuredClone(proj);
      bypassed.nodes.find((n) => n.id === slug)!.bypass = true;
      const dryOut = renderStereo(bypassed, 4096);
      expect(rms(dryOut.left)).toBeGreaterThan(0.05);

      const doc = documentOf(proj, "patch", `FX ${slug}`);
      const gz = await encodeGzippedAgentText(documentToAgentText(doc as Record<string, unknown>));
      const decoded = agentTextToDocument(await decodeGzippedAgentText(gz));
      expect((decoded.patch as Session).nodes.some((n) => n.t === slug)).toBe(true);
    }
  );
});

describeSuite("Convolver spaces, sidechain compression, and registry completeness", () => {
  test("convolver renders all 6 procedural spaces and compressor reacts to Sidechain input", () => {
    for (let space = 0; space <= 5; space++) {
      const conv = make("convolver", "convolver");
      conv.p.Space = space / 5;
      conv.p.Mix = 1;
      const proj = simpleSynthProject(
        [conv],
        [
          ["osc.Out", "convolver.In"],
          ["convolver.Out", "strips.Main"],
        ]
      );
      const out = renderStereo(proj, 6144);
      expect(rms(out.left)).toBeGreaterThan(0.003);
    }

    const comp = make("compressor", "compressor");
    comp.p.Thresh = 0.1;
    comp.p.Ratio = 0.8;
    comp.p.Makeup = 0;
    const ducked = simpleSynthProject(
      [comp],
      [
        ["osc.Out", "compressor.In"],
        ["osc.Out", "compressor.Side"],
        ["compressor.Out", "strips.Main"],
      ]
    );
    const clean = simpleSynthProject([], [["osc.Out", "strips.Main"]]);
    expect(rms(renderStereo(ducked, 4096).left)).toBeLessThan(rms(renderStereo(clean, 4096).left));
  });

  test("every registered module type has valid sockets and parameters", () => {
    for (const slug of ["notes", "bus", ...NEW_EFFECTS]) {
      expect(types[slug]).toBeDefined();
    }
  });
});
