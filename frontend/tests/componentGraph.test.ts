import { describe, expect, test } from "vitest";
import {
  decodeGzippedAgentText,
  documentToAgentText,
  encodeGzippedAgentText,
  fromBase64Url,
  gunzipText,
} from "../src/documents/agentGzip";
import { composeDocument, decomposeDocument } from "../src/documents/componentGraph";
import { documentOf, prepare } from "../src/documents/documents";
import { starterSession } from "../src/editor/starter";
import type { EffectTarget } from "../src/library/effectRack";
import { addInstrument, instrumentAt } from "../src/library/multiInstrument";
import { buildOfficialCatalogSeeds } from "./fixtures/officialCatalog";
import { bloom } from "./fixtures/presets";

describe("gzipped agent-text DAG decompose and compose", () => {
  test("round-trips all 41 official catalog items across all 7 kinds", async () => {
    const seeds = buildOfficialCatalogSeeds();
    expect(seeds).toHaveLength(41);

    for (const seed of seeds) {
      const bundle = await decomposeDocument(seed.doc);
      expect(bundle.version).toBe(2);
      expect(bundle.components.length).toBeGreaterThanOrEqual(1);

      const root = bundle.components.find((c) => c.sha256 === bundle.rootSha256)!;
      expect(root.kind).toBe(seed.kind);
      const rawText = await gunzipText(fromBase64Url(root.ownBytesB64));
      expect(rawText.startsWith(`Voltaflora ${seed.kind} `)).toBe(true);

      const composed = await composeDocument(bundle, bundle.rootSha256, seed.title);
      expect(composed.kind).toBe(seed.kind);
      expect(composed.name).toBe(seed.title);

      const fxDest: EffectTarget | null = seed.kind === "fx" ? { kind: "send", bus: "A" } : null;
      const staged = prepare(starterSession(), composed, null, "A", null, 0, fxDest);
      expect(staged.g).toBeDefined();
    }
  });

  test("normalizes hybrid kit sub-components and shares identical kit_bus effect SHA", async () => {
    const seeds = buildOfficialCatalogSeeds();
    const hybridKit = seeds.find((s) => s.slug === "hybrid-modular-kit")!;
    const wideChorus = seeds.find((s) => s.slug === "wide-ensemble-chorus")!;

    const kitBundle = await decomposeDocument(hybridKit.doc);
    const chorusBundle = await decomposeDocument(wideChorus.doc);

    const kitRoot = kitBundle.components.find((c) => c.sha256 === kitBundle.rootSha256)!;
    expect(kitRoot.refs.some((r) => r.role === "kit_pad")).toBe(true);
    const busRef = kitRoot.refs.find((r) => r.role === "kit_bus");
    expect(busRef).toBeDefined();
    expect(busRef?.childSha256).toBe(chorusBundle.rootSha256);
  });

  test("decomposes every instrument, note row and drum row of a multi-instrument project", async () => {
    const g = bloom();
    g.drums[0].hits = [0];
    for (const [slot, name] of [
      [1, "Sub Bass"],
      [2, "Glass Lead"],
    ] as const) {
      expect(addInstrument(g)).toBe(slot);
      const layer = instrumentAt(g, slot);
      layer.name = name;
      layer.notes[0] = structuredClone(g.notes[0]);
      delete layer.patterns;
    }
    const doc = documentOf(g, "project", "Trio") as Record<string, unknown>;
    const bundle = await decomposeDocument(doc);
    const bySha = new Map(bundle.components.map((c) => [c.sha256, c]));
    const slots = (sha: string, role: string) =>
      bySha
        .get(sha)!
        .refs.filter((r) => r.role === role)
        .map((r) => r.slot);
    expect(slots(bundle.rootSha256, "inst_a")).toEqual([0, 1, 2]);
    const sketch = bySha.get(bundle.rootSha256)!.refs.find((r) => r.role === "sketch")!;
    expect(slots(sketch.childSha256, "notes_track")).toEqual([0, 1, 2]);
    expect(slots(sketch.childSha256, "drums_track")).toEqual([0]);

    const composed = await composeDocument(bundle);
    const staged = prepare(starterSession(), composed, null, "A").g;
    expect(instrumentAt(staged, 1).name).toBe("Sub Bass");
    expect(instrumentAt(staged, 2).name).toBe("Glass Lead");
  });

  test("encodes and decodes offline vfgz: gzipped agent text", async () => {
    const seeds = buildOfficialCatalogSeeds();
    const bells = seeds.find((s) => s.slug === "copper-bells")!;
    const text = documentToAgentText(bells.doc, bells.title);
    const encoded = await encodeGzippedAgentText(text);
    expect(encoded.startsWith("vfgz:")).toBe(true);
    expect(encoded.length).toBeLessThan(text.length);
    const decoded = await decodeGzippedAgentText(encoded);
    expect(decoded).toBe(text);
  });
});
