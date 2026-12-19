import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, types } from "../src/modules/modules";
import { bloom } from "./fixtures/presets";

test("mixer gain, silence, equal-power mono and stereo fold tests", async () => {
  const { faderSpec, faderLabel, faderPosition, actual } = await import("../src/engine/values");
  const { busTypes } = await import("../src/modules/summer");
  const close = (a: any, b: any) => assert(Math.abs(a - b) < 1e-9, a + " != " + b);
  assert.equal(faderLabel(0), "−∞ dB");
  assert.equal(faderLabel(1), "+6.0 dB");
  assert.equal(faderLabel(faderPosition(1)), "0.0 dB");
  for (const gain of [0, 0.0001, 0.1, 0.5, 1, 10 ** 0.3])
    close(actual(faderSpec, faderPosition(gain)), gain);
  const sink: Record<string, any> = {},
    p = { TestVol: 1, TestPan: 0 };
  const processor = (signal: any) =>
    busTypes.summer.prepare({ n: { channels: ["Test"] }, r: { Test: signal }, p, sink, host: {} });
  const mono = processor({ v: 1 });
  mono();
  close(sink.l, Math.SQRT1_2);
  close(sink.r, Math.SQRT1_2);
  for (const pan of [-1, -0.75, -0.25, 0, 0.5, 1]) {
    p.TestPan = pan;
    mono();
    close(sink.l ** 2 + sink.r ** 2, 1);
    close(sink.r, Math.sin(((pan + 1) * Math.PI) / 4));
  }
  const stereo = processor({ contract: { domain: "stereo" }, l: 0.2, r: 0.6 });
  for (const [pan, l, r] of [
    [0, 0.2, 0.6],
    [-1, 0.8, 0],
    [1, 0, 0.8],
    [-0.5, 0.2 + 0.6 * Math.SQRT1_2, 0.6 * Math.SQRT1_2],
  ]) {
    p.TestPan = pan;
    stereo();
    close(sink.l, l);
    close(sink.r, r);
  }
  p.TestVol = 0;
  stereo();
  close(sink.l, 0);
  close(sink.r, 0);
  const family = {
    inputs: new Map([["summer.Test", "osc.Out"]]),
    outputs: { "osc.Out": "audio" },
    size: 2,
    poly: Object.assign(new Set(["osc"]), { single: new Set() }),
    stacks: [
      { signals: { "osc.Out": { v: 0 } }, left: Math.SQRT2, right: 0 },
      { signals: { "osc.Out": { v: 1 } }, left: 0, right: Math.SQRT2 },
    ],
  };
  p.TestVol = 1;
  p.TestPan = -1;
  const spread = busTypes.summer.prepare({
    n: { id: "summer", channels: ["Test"] },
    r: { Test: {} },
    p,
    sink,
    host: { g: { settings: { unison: 2 } } },
    family,
  });
  spread();
  close(sink.l, 1);
  close(sink.r, 0);
  console.log("Passed mixer gain, silence, equal-power mono and stereo fold tests.");
});

test("post-fader taps, shared send sum, dry isolation, reconnection, effect replacement and cleanup", async () => {
  const { verify, strips, boundary, sendLinks, removeChannel, reconnect, insertEffect, addSend } =
    await import("../src/library/sketch");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { layout } = await import("../src/engine/graph");
  const g = bloom(),
    strip = strips(g),
    input = boundary(g, "A", "sendin"),
    output = boundary(g, "A", "sendout");
  const fx = g.nodes.find((n: ModuleNode) => n.t === "syncdelay");
  assert(!layout(g).delayed.length);
  const e = new Ensemble(48000);
  g.drums[0].hits = [0];
  strip.p.MainSendA = 0.5;
  strip.p.DrumsSendA = 1;
  strip.p.MainPan = 1;
  verify(g);
  e.set(g);
  e.running = true;
  const tick = () => {
    e.render(new Float32Array(64), new Float32Array(64));
    return e.parts[0].stacks[0].signals;
  };
  const close = (a: any, b: any) => assert(Math.abs(a - b) < 1e-8, a + " != " + b);
  const a = tick();
  const peaks = e.parts[0].stacks[0].meters;
  assert(peaks.inMainL > 0 && peaks.inMainR > 0 && peaks[input.id + "R"] > 0);
  assert(a["strips.MainDry"].r && a["strips.DrumsDry"].l);
  close(a["strips.MainA"].l, 0);
  close(a["strips.MainA"].r, a["strips.MainDry"].r * 0.125);
  close(a[input.id + ".Stereo"].r, a["strips.MainA"].r + a["strips.DrumsDry"].r);
  e.setKnob("strips", "DrumsVol", 0);
  const b = tick();
  close(b["strips.DrumsA"].r, 0);
  close(b[input.id + ".Stereo"].r, b["strips.MainA"].r);
  e.setKnob("strips", "MainSendA", 0);
  const c = tick();
  close(c[input.id + ".Stereo"].r, 0);
  assert(c["strips.MainDry"].r);
  const links = sendLinks(g, "A");
  g.wires = g.wires.filter((w) => !links.some((l) => l[1] === w[1]));
  reconnect(g, "A");
  reconnect(g, "A");
  verify(g);
  g.nodes = g.nodes.filter((n) => n !== fx);
  g.wires = g.wires.filter((w) => !w.some((k: string) => k.startsWith(fx!.id + ".")));
  verify(g);
  const replacement = make("delay");
  replacement.section = "A";
  insertEffect(g, replacement);
  g.nodes.push(replacement);
  assert.equal(replacement.p.Mix, 1);
  assert(g.wires.some(([a, b]) => a === input.id + ".Mono" && b === "delay.In"));
  assert(g.wires.some(([a, b]) => a === "delay.Out" && b === output.id + ".In"));
  g.lanes[0].push({
    dest: "strips.DrumsSendA",
    points: [
      [0, 0.25],
      [1, 0.75],
    ],
    on: true,
    shape: "Linear",
  });
  verify(g);
  removeChannel(g, "A");
  verify(g);
  assert(!g.lanes[0].length);
  addSend(g);
  verify(g);
  assert.equal(strip.p.MainSendA, 0);
  assert.equal(strip.p.DrumsSendA, 0);
  console.log(
    "Passed post-fader taps, shared send sum, dry isolation, reconnection, effect replacement and cleanup."
  );
});

test("stereo effects, dry bypass, poly inserts, stereo chaining, echo timing, cross-feedback and live tempo changes", async () => {
  const { stereoFx, divisions, secondsFor } = await import("../src/modules/stereoFx");
  const { addSend, insertEffect, verify, boundary } = await import("../src/library/sketch");
  const { bloom } = await import("./fixtures/presets");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { resolve } = await import("../src/engine/voices");
  const index = (label: string) => divisions.findIndex((d) => d.label === label);
  const impulse = (
    t: any,
    sr: number,
    bpm: number,
    patch: Record<string, any> = {},
    stereo = true
  ) => {
    const In = { contract: { domain: stereo ? "stereo" : "audio" }, l: 0, r: 0, v: 0 },
      Out: import("../src/engine/model").Signal = { v: 0 };
    const p = Object.fromEntries(Object.entries<any>(types[t].params).map(([k, d]) => [k, d[2]]));
    Object.assign(p, { Mix: 1 }, patch);
    const host = { g: { bpm } },
      s = { a: 0, b: 0, c: 0 };
    const tick = types[t].prepare({ n: make(t), host, sr, s, p, r: { In }, o: { Out } });
    return { In, Out, p, tick, host };
  };
  for (const sr of [44100, 48000]) {
    for (const t of Object.keys(stereoFx)) {
      const { In, Out, p, tick } = impulse(t, sr, 120);
      p.Mix = 0;
      In.l = 0.47;
      In.r = -0.22;
      tick();
      assert.equal(Out.l, 0.47);
      assert.equal(Out.r, -0.22);
      p.Mix = 1;
      In.l = In.r = 0;
      let power = 0,
        side = 0;
      for (let i = 0; i < sr; i++) {
        tick();
        power += Out.l ** 2 + Out.r ** 2;
        side += (Out.l - Out.r) ** 2;
      }
      assert(Number.isFinite(power) && power > 0.00001 && side > 0.00001, t);
      const g = bloom(),
        n = make(t);
      g.nodes.push(n);
      g.wires = g.wires.filter(([, d]) => d !== "strips.Main");
      g.wires.push(["vca.Out", t + ".In"], [t + ".Out", "strips.Main"]);
      verify(g);
      assert(resolve(g).has(t));
      const e = new Ensemble(sr);
      e.set(g);
      e.running = true;
      const l = new Float32Array(2048),
        r = l.slice();
      e.render(l, r);
      assert(
        l.some(Boolean) && r.some(Boolean) && l.every(Number.isFinite) && r.every(Number.isFinite)
      );
    }
    for (const bpm of [90, 120, 175]) {
      const { In, Out, tick } = impulse(
        "syncdelay",
        sr,
        bpm,
        { Left: index("1/8."), Right: index("1/4T"), Feedback: 0 },
        false
      );
      let l = 0,
        r = 0,
        le = 0,
        re = 0;
      for (let i = 0; i < sr; i++) {
        In.v = +(i === 0);
        tick();
        l += i * Out.l;
        r += i * Out.r;
        le += Out.l;
        re += Out.r;
      }
      assert(Math.abs(l - (sr * 45) / bpm) < 1e-6 && Math.abs(r - (sr * 40) / bpm) < 1e-6);
      assert(Math.abs(le - 1) < 1e-6 && Math.abs(re - 1) < 1e-6);
    }
  }
  const test = impulse("syncdelay", 48000, 120, {
    Left: index("1/8"),
    Right: index("1/8"),
    Feedback: 0.5,
    Cross: 1,
  });
  test.In.l = 1;
  test.tick();
  test.In.l = 0;
  for (let i = 1; i <= 24000; i++) {
    test.tick();
    if (i === 12000) {
      assert.equal(test.Out.l, 1);
      assert.equal(test.Out.r, 0);
    }
  }
  assert.equal(test.Out.l, 0);
  assert.equal(test.Out.r, 0.5);
  test.host.g.bpm = 60;
  for (let i = 0; i < 1000; i++) test.tick();
  test.In.l = 1;
  test.tick();
  test.In.l = 0;
  for (let i = 0; i < 24000; i++) test.tick();
  assert(test.Out.l >= 1);
  assert.equal(secondsFor(index("1/1."), 35), 360 / 35);
  const g = bloom();
  addSend(g, 0.3, "reverb");
  const reverb = g.nodes.find((n: ModuleNode) => n.t === "reverb");
  assert.equal(reverb!.p.Mix, 1);
  const fx = make("chorus");
  fx.section = "B";
  insertEffect(g, fx);
  g.nodes.push(fx);
  assert(fx.p.Mix < 1);
  verify(g);
  assert(g.wires.some(([a, b]) => a === reverb!.id + ".Out" && b === "chorus.In"));
  assert(
    g.wires.some(([a, b]) => a === "chorus.Out" && b === boundary(g, "B", "sendout").id + ".In")
  );
  assert(!resolve(g).has("chorus"));
  console.log(
    "Passed stereo effects, dry bypass, poly inserts, stereo chaining, echo timing, cross-feedback and live tempo changes."
  );
});
