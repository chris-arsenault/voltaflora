import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, types } from "../src/modules/modules";

test("six filter modes at maximum resonance and distinct clean, tape and BBD echoes in both delays at 44.1 and 48 kHz", async () => {
  const unit = (t: any, params: Record<string, any> = {}, connected: any = [], sr = 48000) => {
    const d = types[t],
      p = Object.fromEntries(Object.entries<any>(d.params).map(([k, v]) => [k, v[2]]));
    const r = Object.fromEntries<any>(
      Object.keys(d.inputs).map((k) => [
        k,
        {
          v: d.defaults?.[k] ?? 0,
          contract: connected.includes(k) ? { domain: d.inputs[k][0] } : undefined,
        },
      ])
    );
    const o = Object.fromEntries<any>(Object.keys(d.outputs).map((k) => [k, { v: 0 }]));
    const s: Record<string, any> = { a: 0, b: 0, c: 0, z: 0 },
      host = { g: { bpm: 120 }, signals: {} };
    const tick = d.prepare({ s, p: Object.assign(p, params), r, o, sr, host, n: make(t) });
    return { tick, s, p, r, o };
  };
  const coin = unit("bernoulli", { Chance: 1 });
  coin.r.In.v = 1;
  coin.tick();
  assert.equal(coin.o.A.v, 1);
  coin.p.Chance = 0;
  coin.tick();
  assert.equal(coin.o.A.v, 1);
  coin.r.In.v = 0;
  coin.tick();
  assert.equal(coin.o.A.v + coin.o.B.v, 0);
  coin.r.In.v = 1;
  coin.tick();
  assert.equal(coin.o.B.v, 1);
  const shift = unit("turing", { Length: 5, Change: 0 }, ["Clock"]);
  const step = () => {
    shift.r.Clock.v = 1;
    shift.tick();
    const v = shift.o.CV.v;
    shift.r.Clock.v = 0;
    shift.tick();
    return v;
  };
  const pattern = Array.from({ length: 5 }, step);
  assert.deepEqual(pattern, Array.from({ length: 5 }, step));
  shift.r.Reset.v = 1;
  shift.tick();
  shift.r.Reset.v = 0;
  assert.deepEqual(pattern, Array.from({ length: 5 }, step));
  shift.p.Change = 1;
  assert.notDeepEqual(pattern, Array.from({ length: 5 }, step));
  const slope = unit("slope", { Rise: 1, Fall: 2 });
  slope.r.Trig.v = 1;
  for (let i = 0; i < 53; i++) slope.tick();
  assert(slope.o.EOR.v && slope.o.Out.v > 0.9);
  slope.r.Trig.v = 0;
  for (let i = 0; i < 98; i++) slope.tick();
  assert(slope.o.EOC.v && slope.o.Out.v === 0);
  slope.r.In.v = 0.5;
  for (let i = 0; i < 40; i++) slope.tick();
  assert.equal(slope.o.Out.v, 0.5);
  slope.p.Cycle = 1;
  for (let i = 0; i < 12; i++) slope.tick();
  assert(slope.o.Out.v > 0.5);
  const bank = unit("resonator", { Ring: 0.085, Mix: 1 });
  bank.r.Strike.v = 1;
  let early = 0,
    tail = 0;
  for (let i = 0; i < 12000; i++) {
    bank.tick();
    bank.r.Strike.v = 0;
    if (i < 2000) early += bank.o.Out.v ** 2;
    if (i > 10000) tail += bank.o.Out.v ** 2;
  }
  assert(early > 1 && tail < early * 0.000001);
  console.log(
    "Passed seeded looping, clock reset, gate latching, function stages, idle slew, cycling and resonator decay."
  );
  for (const sr of [44100, 48000]) {
    for (const Mode of [0, 1, 2, 3, 4, 5]) {
      const f = unit("filter", { Mode, Cutoff: 1200, Res: 1, Drive: 0.95, Bias: 0.33 }, [], sr);
      let energy = 0;
      for (let i = 0; i < 4096; i++) {
        f.r.In.v = Math.sin(i * 0.18);
        f.r.CV.v = Math.sin(i * 0.013) * 3;
        f.tick();
        assert(Number.isFinite(f.o.Out.v) && Math.abs(f.o.Out.v) < 3);
        energy += f.o.Out.v ** 2;
      }
      assert(energy > 0);
    }
    for (const t of ["delay", "syncdelay"]) {
      const traces = [];
      for (const Type of [0, 1, 2]) {
        const fx = unit(
          t,
          { Type, Age: 0.82, Mix: 1, Time: 40, Left: 2, Right: 2, Feedback: 0.45 },
          [],
          sr
        );
        const samples = new Float32Array(Math.round(sr * 0.23));
        for (let i = 0; i < samples.length; i++) {
          fx.r.In.v = i < 100 ? Math.sin(i * 0.7) : 0;
          fx.tick();
          samples[i] = fx.o.Out.v;
        }
        assert(samples.every(Number.isFinite) && samples.some((x) => Math.abs(x) > 0.001));
        traces.push(samples);
      }
      assert.notDeepEqual(traces[0], traces[1]);
      assert.notDeepEqual(traces[1], traces[2]);
    }
  }
  console.log(
    "Passed six filter modes at maximum resonance and distinct clean, tape and BBD echoes in both delays at 44.1 and 48 kHz."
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
    echo = old.nodes.find((n: ModuleNode) => n.t === "syncdelay");
  for (const k of ["Mode", "Drive", "Bias"]) delete n!.p[k];
  delete echo!.p.Type;
  delete echo!.p.Age;
  const loaded = prepare(bloom(), documentOf(old, "patch")).g;
  assert.equal(loaded.nodes.find((n: ModuleNode) => n.t === "filter").p.Mode, 0);
  assert.equal(loaded.nodes.find((n: ModuleNode) => n.t === "syncdelay").p.Type, 0);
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
