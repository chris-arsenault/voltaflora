import { describe, expect, test } from "vitest";
import {
  agentTextToDocument,
  decodeGzippedAgentText,
  documentToAgentText,
  encodeGzippedAgentText,
} from "../src/documents/agentGzip";
import { documentOf, prepare } from "../src/documents/documents";
import { starterSession } from "../src/editor/starter";
import type { EffectTarget } from "../src/library/effectRack";
import { addInstrument, instrumentAt } from "../src/library/multiInstrument";
import { buildOfficialCatalogSeeds } from "./fixtures/officialCatalog";
import { bloom } from "./fixtures/presets";

describe("agent text documents", () => {
  test("round-trips all 41 official catalog items across all 7 kinds", () => {
    const seeds = buildOfficialCatalogSeeds();
    expect(seeds).toHaveLength(41);

    for (const seed of seeds) {
      const text = documentToAgentText(seed.doc, seed.title);
      expect(text.startsWith(`Voltaflora ${seed.kind} 1 `)).toBe(true);
      const composed = agentTextToDocument(text);
      expect(composed.kind).toBe(seed.kind);
      expect(composed.name).toBe(seed.title);
      expect(documentToAgentText(composed)).toBe(text);

      const fxDest: EffectTarget | null = seed.kind === "fx" ? { kind: "send", bus: "A" } : null;
      const staged = prepare(starterSession(), composed, null, "A", null, 0, fxDest);
      expect(staged.g).toBeDefined();
    }
  });

  test("keeps every instrument of a multi-instrument project", () => {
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
    const composed = agentTextToDocument(documentToAgentText(doc));
    const staged = prepare(starterSession(), composed, null, "A").g;
    expect(instrumentAt(staged, 1).name).toBe("Sub Bass");
    expect(instrumentAt(staged, 2).name).toBe("Glass Lead");
  });

  test("remembers which Seedbank patch each instrument came from", () => {
    const seeds = buildOfficialCatalogSeeds();
    const bells = seeds.find((s) => s.slug === "copper-bells")!;
    const text = documentToAgentText(bells.doc, "Bells").replace("\n", '\nFrom "copper-bells"\n');
    const patch = agentTextToDocument(text);
    expect(documentToAgentText(patch)).toBe(text);

    // It follows the sound into the main instrument, an added one, and out again.
    let g = bloom();
    addInstrument(g);
    for (const slot of [0, 1]) g = prepare(g, patch, null, "A", null, slot).g;
    const project = documentOf(g, "project", "Two") as Record<string, unknown>;
    const again = documentToAgentText(agentTextToDocument(documentToAgentText(project)));
    expect(again.match(/^From "copper-bells"$/gm)).toHaveLength(2);

    // Loading a sound that came from nowhere clears it.
    const plain = agentTextToDocument(documentToAgentText(bells.doc));
    g = prepare(g, plain, null, "A", null, 0).g;
    expect(g.from).toBeUndefined();
    expect(instrumentAt(g, 1).from).toBe("copper-bells");
    expect(() => agentTextToDocument('Voltaflora fx 1 "X"\nFrom "a"\n')).toThrow(/Only a patch/);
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
