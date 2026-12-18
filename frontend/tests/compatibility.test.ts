import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { types } from "../src/modules/modules";
import { Ensemble } from "../src/engine/ensemble";
import { instruments } from "../src/library/instruments";
import { bloom } from "../src/library/sketch";
import { auditionGraph } from "../src/library/listen";
import { readDocument, describe } from "../src/documents/recipe";
import { documentOf, prepare } from "../src/documents/documents";
import documents from "./fixtures/documents.json";
import reference from "./fixtures/renders.json";

// Recorded on 85546eb with Node 24. Reset both noise and ID order for each graph.
test("registered module IDs preserve the original registry", () => {
  expect(Object.keys(types)).toEqual(expect.arrayContaining(reference.ids));
});
const patches = [...instruments, { name: "Daybreak", create: bloom, style: "" }];
for (const rate of [44100, 48000]) {
  test.each(patches)(
    "$name " + rate + " Hz stereo matches the original samples",
    ({ name, create, style }) => {
      let seed = 42,
        serial = 0;
      const ids = vi
        .spyOn(crypto, "randomUUID")
        .mockImplementation(
          () => `${(++serial).toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`
        );
      const noise = vi.spyOn(Math, "random").mockImplementation(() => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296;
      });
      try {
        const engine = new Ensemble(rate);
        const project = create();
        engine.set(style ? auditionGraph(project, style) : project);
        engine.running = true;
        const left = new Float32Array(rate),
          right = left.slice();
        engine.render(left, right);
        const digest = createHash("sha256").update(left).update(right).digest("hex");
        expect(digest).toEqual(Reflect.get(reference.renders, name + " " + rate));
      } finally {
        noise.mockRestore();
        ids.mockRestore();
      }
    }
  );
}
test.each(documents)("opens and round trips v1 $kind JSON and text", ({ kind, json, text }) => {
  for (const data of [JSON.stringify(json), text]) {
    const original = readDocument(data);
    const first = prepare(bloom(), original);
    const saved = documentOf(first.g, kind, original.name, first.alternate, first.bank);
    const second = prepare(bloom(), readDocument(JSON.stringify(saved)));
    expect(documentOf(second.g, kind, original.name, second.alternate, second.bank)).toEqual(saved);
    expect(
      readDocument(describe(first.g, kind, original.name, first.alternate, first.bank)).kind
    ).toBe(kind);
  }
});
