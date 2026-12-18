import { test } from "vitest";
import { prepare, documentOf } from "../src/documents/documents";
import { readDocument, describe } from "../src/documents/recipe";
import assert from "node:assert/strict";
import { instruments } from "../src/library/instruments";
import { auditionGraph } from "../src/library/listen";
import { bloom } from "../src/library/sketch";
import { ensureKit } from "../src/library/kit";
import { Ensemble } from "../src/engine/ensemble";
test("library-check", async () => {
  let total = 0;

  assert.equal(new Set(instruments.map((p) => p.name)).size, instruments.length);
  for (const p of instruments)
    try {
      const g = p.create(),
        d = readDocument(describe(g, "patch")),
        current = bloom();
      ensureKit(current);
      const loaded = prepare(current, documentOf(g, "patch")).g;
      assert.deepEqual(loaded.notes, current.notes);
      assert.deepEqual(loaded.drums, current.drums);
      prepare(current, d, null, "A", 0);
      const a = auditionGraph(d.patch, p.style);
      const e = new Ensemble(32000);
      e.set(a);
      e.running = true;
      const l = new Float32Array(64000),
        r = l.slice();
      e.render(l, r);
      let high = 0,
        sum = 0;
      for (const channel of [l, r])
        for (const x of channel) {
          high = Math.max(high, Math.abs(x));
          sum += x * x;
        }
      const rms = Math.sqrt(sum / (2 * l.length));
      console.log(p.name, high.toFixed(4), rms.toFixed(5));
      assert(rms > 0.0001 && high <= 1);
      total++;
    } catch (e: any) {
      console.log("FAIL", p.name, e.message);
      throw e;
    }
  console.log("Passed", total);
});
