import { describe, expect, test } from "vitest";
import {
  decodeGzippedAgentText,
  documentToAgentText,
  encodeGzippedAgentText,
  fromBase64Url,
  gunzipText,
} from "../src/documents/agentGzip";
import { composeDocument, decomposeDocument } from "../src/documents/componentGraph";
import { prepare } from "../src/documents/documents";
import { starterSession } from "../src/editor/starter";
import type { EffectTarget } from "../src/library/effectRack";
import { buildOfficialCatalogSeeds } from "./fixtures/officialCatalog";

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
