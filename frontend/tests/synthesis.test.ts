import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, types } from "../src/modules/modules";
import { traceModule } from "./traceModule";

test("six filter modes at maximum resonance and distinct clean, tape and BBD echoes with free and synced times at 44.1 and 48 kHz", async () => {
  const unit = (t: string, params: Record<string, number> = {}, sr = 48000) => {
    const inputs: Record<string, true> = {};
    for (const k of Object.keys(types[t].inputs)) inputs[k] = true;
    const m = traceModule(t, { params, inputs, sr, bpm: 120 });
    for (const [k, v] of Object.entries(types[t].defaults ?? {})) m.setInput(k, Number(v));
    return m;
  };
  const coin = unit("bernoulli", { Chance: 1 });
  coin.setInput("In", 1);
  coin.step();
  assert.equal(coin.out("A"), 1);
  coin.setParam("Chance", 0);
  coin.step();
  assert.equal(coin.out("A"), 1);
  coin.setInput("In", 0);
  coin.step();
  assert.equal(coin.out("A") + coin.out("B"), 0);
  coin.setInput("In", 1);
  coin.step();
  assert.equal(coin.out("B"), 1);
  coin.destroy();

  const shift = unit("turing", { Length: 5, Change: 0 });
  const step = () => {
    shift.setInput("Clock", 1);
    shift.step();
    const v = shift.out("CV");
    shift.setInput("Clock", 0);
    shift.step();
    return v;
  };
  const pattern = Array.from({ length: 5 }, step);
  assert.deepEqual(pattern, Array.from({ length: 5 }, step));
  shift.setInput("Reset", 1);
  shift.step();
  shift.setInput("Reset", 0);
  assert.deepEqual(pattern, Array.from({ length: 5 }, step));
  shift.setParam("Change", 1);
  assert.notDeepEqual(pattern, Array.from({ length: 5 }, step));
  shift.destroy();

  const slope = unit("slope", { Rise: 1, Fall: 2 });
  slope.setInput("Trig", 1);
  for (let i = 0; i < 53; i++) slope.step();
  assert(slope.out("EOR") && slope.out("Out") > 0.9);
  slope.setInput("Trig", 0);
  for (let i = 0; i < 98; i++) slope.step();
  assert(slope.out("EOC") && slope.out("Out") === 0);
  slope.setInput("In", 0.5);
  for (let i = 0; i < 40; i++) slope.step();
  assert.equal(slope.out("Out"), 0.5);
  slope.setParam("Cycle", 1);
  for (let i = 0; i < 12; i++) slope.step();
  assert(slope.out("Out") > 0.5);
  slope.destroy();

  const bank = unit("resonator", { Ring: 0.085, Mix: 1 });
  bank.setInput("Strike", 1);
  let early = 0,
    tail = 0;
  for (let i = 0; i < 12000; i++) {
    bank.step();
    bank.setInput("Strike", 0);
    const out = bank.out("Out");
    if (i < 2000) early += out ** 2;
    if (i > 10000) tail += out ** 2;
  }
  assert(early > 1 && tail < early * 0.000001);
  bank.destroy();
  console.log(
    "Passed seeded looping, clock reset, gate latching, function stages, idle slew, cycling and resonator decay."
  );
  for (const sr of [44100, 48000]) {
    for (const Mode of [0, 1, 2, 3, 4, 5]) {
      const f = unit("filter", { Mode, Cutoff: 1200, Res: 1, Drive: 0.95, Bias: 0.33 }, sr);
      let energy = 0;
      for (let i = 0; i < 4096; i++) {
        f.setInput("In", Math.sin(i * 0.18));
        f.setInput("CV", Math.sin(i * 0.013) * 3);
        f.step();
        const out = f.out("Out");
        assert(Number.isFinite(out) && Math.abs(out) < 3);
        energy += out ** 2;
      }
      assert(energy > 0);
      f.destroy();
    }
    for (const sync of [false, true]) {
      const traces = [];
      for (const Type of [0, 1, 2]) {
        const fx = traceModule("delay", {
          node: { ...make("delay"), sync },
          params: { Type, Age: 0.82, Mix: 1, Time: 40, Division: 2, Feedback: 0.45 },
          inputs: { In: true },
          sr,
          bpm: 120,
        });
        const samples = new Float32Array(Math.round(sr * 0.23));
        for (let i = 0; i < samples.length; i++) {
          fx.setInput("In", i < 100 ? Math.sin(i * 0.7) : 0);
          fx.step();
          samples[i] = fx.out("Out");
        }
        assert(samples.every(Number.isFinite) && samples.some((x) => Math.abs(x) > 0.001));
        traces.push(samples);
        fx.destroy();
      }
      assert.notDeepEqual(traces[0], traces[1]);
      assert.notDeepEqual(traces[1], traces[2]);
    }
  }
  console.log(
    "Passed six filter modes at maximum resonance and distinct clean, tape and BBD echoes with free and synced times at 44.1 and 48 kHz."
  );
});

test("legacy tone defaults, named controls and bypass in agent text, and audible Copper Bells project playback", async () => {
  const { copperBells } = await import("./fixtures/presets");
  const { readDocument, describe } = await import("../src/documents/recipe");
  const { documentOf, fromLegacy, prepare } = await import("../src/documents/documents");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { bloom } = await import("./fixtures/presets");
  const old = bloom(),
    n = old.nodes.find((n: ModuleNode) => n.t === "filter"),
    echo = old.nodes.find((n: ModuleNode) => n.t === "delay");
  for (const k of ["Mode", "Drive", "Bias"]) delete n!.p[k];
  delete echo!.p.Type;
  delete echo!.p.Age;
  const loaded = prepare(bloom(), documentOf(old, "patch")).g;
  assert.equal(loaded.nodes.find((n: ModuleNode) => n.t === "filter").p.Mode, 0);
  assert.equal(loaded.nodes.find((n: ModuleNode) => n.t === "delay").p.Type, 0);
  const original = copperBells();
  original.nodes.find((n: ModuleNode) => n.t === "filter")!.bypass = true;
  const text = describe(original, "patch");
  assert(text.includes("Ladder") && text.includes("Tape") && text.includes(".bypass true"));
  const g = prepare(bloom(), readDocument(text)).g;
  assert(g.nodes.find((n: ModuleNode) => n.t === "filter").bypass);
  assert.equal(g.mods.length, 4);
  const e = new Ensemble(48000);
  e.set(prepare(bloom(), fromLegacy(copperBells())).g);
  e.running = true;
  const l = new Float32Array(24000);
  e.render(l, l.slice());
  assert(l.every(Number.isFinite) && l.some((x) => Math.abs(x) > 0.05));
  console.log(
    "Passed legacy tone defaults, named controls and bypass in agent text, and audible Copper Bells project playback."
  );
});
