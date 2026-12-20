import type { Mapping } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { instruments } from "./fixtures/instruments";
import { auditionGraph } from "../src/library/listen";
import { Ensemble } from "../src/engine/ensemble";
test("rack-check", async () => {
  // Test the specific interaction each rack is built around. Seed the noise
  // oscillator so random variation cannot mask a disconnected signal path.

  const cuts: Record<string, string> = {
    Krell: "slope.EOC",
    Buchla: "vca.Out",
    Turing: "turing.CV",
    Benjolin: "map.Out",
    Gates: "slope.Out",
    Berlin: "stepseq.Trigger",
    Reich: "divider.P6",
    Switchyard: "formant.Out",
    Rings: "string.Bridge",
    Serge: "unitdelay.Out",
    "On the Run": "noise.Out",
    "Spectral Loom": "spectrum.Bins",
    Subharmonic: "divider.P4",
    "Chord Organ": "spread.Out",
  };
  function render(g: any, sr: number) {
    const original = Math.random;
    let seed = 42;
    Math.random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    try {
      const e = new Ensemble(sr);
      e.set(g);
      e.running = true;
      const l = new Float32Array(sr * 2),
        r = l.slice();
      e.render(l, r);
      return [l, r];
    } finally {
      Math.random = original;
    }
  }
  let tested = 0;
  for (const p of instruments.filter((p) => p.group !== "Sequenced")) {
    const k = p.name.split(" ·")[0],
      src = cuts[k];
    const auditionNotes =
      k === "Chord Organ"
        ? "Play C3 at 0 for 16\nPlay G3 at 0 for 16\nPlay D#4 at 0 for 16"
        : "Play C3 at 0 for 16";
    const a = auditionGraph(p.create(), auditionNotes),
      b = structuredClone(a);
    const wire = b.wires.findIndex(([s]: any) => s === src),
      mod = b.mods.findIndex((m: Mapping) => m.src === src);
    if (wire >= 0) b.wires.splice(wire, 1);
    else {
      assert(mod >= 0, p.name);
      b.mods.splice(mod, 1);
    }
    const sr = 24000,
      base = render(a, sr),
      cut = render(b, sr);
    let diff = 0,
      power = 0;
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < base[c].length; i++) {
        power += base[c][i] ** 2;
        diff += (base[c][i] - cut[c][i]) ** 2;
      }
    const change = Math.sqrt(diff / power);
    console.log(k, src, change.toFixed(5));
    assert(change > 0.001);
    tested++;
  }
  assert.equal(tested, Object.keys(cuts).length);
});
