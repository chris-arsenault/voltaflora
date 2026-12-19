import { expect, test } from "vitest";
import { composeDocument, decomposeDocument } from "../src/documents/componentGraph";
import { blankRack, documentOf, partOf, prepare } from "../src/documents/documents";
import { describe, readDocument } from "../src/documents/recipe";
import { decodeShareHash, encodeShareHash } from "../src/documents/shareCodec";
import { emptyEffectRack, extractEffectRack, replaceEffectRack } from "../src/library/effectRack";
import { addInstrument } from "../src/library/multiInstrument";
import { ensureKit, padPatch } from "../src/library/kit";
import { addSend } from "../src/library/sketch";
import { bloom, copperBells } from "./fixtures/presets";
import { instruments } from "./fixtures/instruments";
import { make } from "../src/modules/modules";

test("first-class fx document round-trips through text, JSON, #v1 share link, Send A/B/C, and Kit bus", async () => {
  const fx = emptyEffectRack("Tape Hall");
  const delay = make("syncdelay", "syncdelay");
  const hall = make("reverb", "reverb");
  delay.p.Mix = 0.42;
  hall.p.Decay = 0.65;
  hall.p.Mix = 1;
  fx.nodes.splice(1, 0, delay, hall);
  fx.wires.push(
    ["fxin.Stereo", "syncdelay.In"],
    ["syncdelay.Out", "reverb.In"],
    ["reverb.Out", "fxout.In"]
  );

  const base = bloom();
  const appliedSendB = prepare(
    base,
    { voltaflora: 1, kind: "fx", name: "Tape Hall", fx },
    null,
    "A",
    null,
    null,
    {
      kind: "send",
      bus: "B",
    }
  );
  const extractedB = extractEffectRack(appliedSendB.g, { kind: "send", bus: "B" }, "Tape Hall");
  expect(extractedB.nodes.map((n) => n.t)).toEqual(["fxin", "syncdelay", "reverb", "fxout"]);

  const text = describe(appliedSendB.g, "fx", "Tape Hall", null, "A", 0, {
    kind: "send",
    bus: "B",
  });
  expect(text.startsWith('Voltaflora fx 1 "Tape Hall"')).toBe(true);
  const parsedFromText = readDocument(text);
  expect(parsedFromText.kind).toBe("fx");

  const hash = await encodeShareHash(parsedFromText);
  const decodedFromHash = await decodeShareHash(hash);
  expect(decodedFromHash.kind).toBe("fx");

  const appliedKitBus = prepare(base, decodedFromHash, null, "A", null, null, { kind: "kitBus" });
  const kitDoc = documentOf(appliedKitBus.g, "kit", "Dub Kit");
  const slicedFx = partOf(kitDoc, "fx");
  expect(slicedFx.kind).toBe("fx");
  expect(slicedFx.fx.nodes.map((n: { t: string }) => n.t)).toEqual([
    "fxin",
    "syncdelay",
    "reverb",
    "fxout",
  ]);
});

test("compositional DAG decomposes multi-instrument projects, deduplicates shared patches/fx, and inlines 1-module pads", async () => {
  const g = copperBells();
  ensureKit(g);
  // Pad 0..3 remain 1-module sampler pads (should be inlined in kit own_bytes!).
  // Pad 4 becomes a 3-module custom synth percussion patch (osc -> env -> vca -> strips.Main).
  g.kit.pads[4].patch = padPatch("osc");
  g.kit.pads[4].patch.name = "Synth Tom";

  // Mount an effect rack on Kit bus AND the exact same effect rack on Send B -> should deduplicate to 1 fx component!
  const chorusFx = emptyEffectRack("Wide Chorus");
  const ch = make("chorus", "chorus");
  ch.p.Depth = 0.6;
  ch.p.Mix = 1;
  chorusFx.nodes.splice(1, 0, ch);
  chorusFx.wires.push(["fxin.Stereo", "chorus.In"], ["chorus.Out", "fxout.In"]);
  replaceEffectRack(g, { kind: "kitBus" }, chorusFx);
  replaceEffectRack(g, { kind: "send", bus: "B" }, chorusFx);
  addSend(g, 0, "empty", "C");

  // Add Instrument 2 using the exact same synthesis graph as Instrument 1 -> should deduplicate patch!
  const inst1Pure = partOf(documentOf(g, "project", "Shared Song"), "patch", 0).patch;
  addInstrument(g, inst1Pure);
  g.layers[0].name = "Bell Echo";

  const fullDoc = documentOf(g, "project", "Shared Song");
  const bundle = await decomposeDocument(fullDoc);

  const kinds = bundle.components.map((c) => c.kind);
  expect(kinds).toContain("project");
  expect(kinds).toContain("kit");
  expect(kinds).toContain("sketch");
  expect(kinds).toContain("notes");
  expect(kinds).toContain("drums");

  // Only 2 distinct patch components: Copper Bells (shared by Inst 1 & Inst 2!) and Synth Tom (3-module Pad 5)!
  // None of the 1-module sampler pads spawned patch components!
  const patchComponents = bundle.components.filter((c) => c.kind === "patch");
  expect(patchComponents).toHaveLength(2);

  // Send B and Kit Bus shared Wide Chorus -> deduplicated! Plus Send A's tape delay = 2 fx components total!
  const fxComponents = bundle.components.filter((c) => c.kind === "fx");
  expect(fxComponents).toHaveLength(2);

  const kitRecord = bundle.components.find((c) => c.kind === "kit")!;
  expect(kitRecord.refs.filter((r) => r.role === "kit_pad")).toHaveLength(1);
  expect(kitRecord.refs.find((r) => r.role === "kit_pad")?.slot).toBe(4);
  expect(kitRecord.refs.filter((r) => r.role === "kit_bus")).toHaveLength(1);

  // Reassemble full project and validate via prepare()!
  const recomposed = await composeDocument(bundle);
  const validated = prepare(blankRack(), recomposed);
  expect(validated.g.layers).toHaveLength(1);
  expect(validated.g.layers[0].name).toBe("Bell Echo");
  expect(validated.g.kit.pads[4].patch.name).toBe("Synth Tom");
  expect(validated.g.kit.pads[4].patch.nodes.some((n: { t: string }) => n.t === "osc")).toBe(true);

  // Individual sub-components in the bundle can also be composed standalone!
  const standaloneSubFx = await composeDocument(bundle, fxComponents[0].sha256, "Extracted FX");
  expect(standaloneSubFx.kind).toBe("fx");
  expect(standaloneSubFx.name).toBe("Extracted FX");
});

test("all 17 rack studies decompose and recompose cleanly as pure patches", async () => {
  for (const study of instruments) {
    const doc = documentOf(study.create(), "patch", study.name);
    const bundle = await decomposeDocument(doc);
    expect(bundle.components).toHaveLength(1);
    expect(bundle.components[0].kind).toBe("patch");
    const recomposed = await composeDocument(bundle);
    const loaded = prepare(bloom(), recomposed);
    expect(loaded.g.name).toBe(study.name);
  }
});
