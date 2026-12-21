import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make } from "../src/modules/modules";
import { bloom } from "./fixtures/presets";
import { traceModule } from "./traceModule";

test("mixer gain, silence, equal-power mono and stereo fold tests", async () => {
  const { faderSpec, faderLabel, faderPosition, actual } = await import("../src/engine/values");
  const close = (a: any, b: any) => assert(Math.abs(a - b) < 1e-9, a + " != " + b);
  assert.equal(faderLabel(0), "−∞ dB");
  assert.equal(faderLabel(1), "+6.0 dB");
  assert.equal(faderLabel(faderPosition(1)), "0.0 dB");
  for (const gain of [0, 0.0001, 0.1, 0.5, 1, 10 ** 0.3])
    close(actual(faderSpec, faderPosition(gain)), gain);

  const summerNode = () =>
    ({ ...make("summer"), id: "summer", channels: ["Test"] }) as unknown as ModuleNode;
  const mono = traceModule("summer", {
    node: summerNode(),
    params: { TestVol: 1, TestPan: 0 },
    inputs: { Test: "audio" },
    allowSpeaker: true,
  });
  mono.setInput("Test", 1);
  mono.step();
  close(mono.sink().l, Math.SQRT1_2);
  close(mono.sink().r, Math.SQRT1_2);
  for (const pan of [-1, -0.75, -0.25, 0, 0.5, 1]) {
    mono.setParam("TestPan", pan);
    mono.step();
    const s = mono.sink();
    close(s.l ** 2 + s.r ** 2, 1);
    close(s.r, Math.sin(((pan + 1) * Math.PI) / 4));
  }
  mono.destroy();

  const stereo = traceModule("summer", {
    node: summerNode(),
    params: { TestVol: 1, TestPan: 0 },
    inputs: { Test: "stereo" },
    allowSpeaker: true,
  });
  stereo.setStereo("Test", 0.2, 0.6);
  for (const [pan, l, r] of [
    [0, 0.2, 0.6],
    [-1, 0.8, 0],
    [1, 0, 0.8],
    [-0.5, 0.2 + 0.6 * Math.SQRT1_2, 0.6 * Math.SQRT1_2],
  ]) {
    stereo.setParam("TestPan", pan);
    stereo.step();
    close(stereo.sink().l, l);
    close(stereo.sink().r, r);
  }
  stereo.setParam("TestVol", 0);
  stereo.step();
  close(stereo.sink().l, 0);
  close(stereo.sink().r, 0);
  stereo.destroy();

  const spread = traceModule("summer", {
    node: summerNode(),
    params: { TestVol: 1, TestPan: -1 },
    polyInputs: { Test: { extKey: "note.Test", domain: "audio" } },
    activeLanes: 2,
    unison: 2,
    allowSpeaker: true,
  });
  spread.setVoice("note.__left", 0, Math.SQRT2);
  spread.setVoice("note.__right", 0, 0);
  spread.setVoice("note.Test", 0, 0);
  spread.setVoice("note.__left", 1, 0);
  spread.setVoice("note.__right", 1, Math.SQRT2);
  spread.setVoice("note.Test", 1, 1);
  spread.step();
  close(spread.sink().l, 1);
  close(spread.sink().r, 0);
  spread.destroy();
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
    t: string,
    sr: number,
    bpm: number,
    patch: Record<string, number> = {},
    stereo = true
  ) =>
    traceModule(t, {
      sr,
      bpm,
      params: { Mix: 1, ...patch },
      inputs: { In: stereo ? "stereo" : "audio" },
    });
  for (const sr of [44100, 48000]) {
    for (const t of Object.keys(stereoFx)) {
      const m = impulse(t, sr, 120);
      m.setParam("Mix", 0);
      m.setStereo("In", 0.47, -0.22);
      m.step();
      assert.equal(m.outL("Out"), 0.47);
      assert.equal(m.outR("Out"), -0.22);
      m.setParam("Mix", 1);
      m.setStereo("In", 0, 0);
      let power = 0,
        side = 0;
      for (let i = 0; i < sr; i++) {
        m.step();
        const l = m.outL("Out");
        const r = m.outR("Out");
        power += l ** 2 + r ** 2;
        side += (l - r) ** 2;
      }
      assert(Number.isFinite(power) && power > 0.00001 && side > 0.00001, t);
      m.destroy();
      const g = bloom(),
        n = make(t, "insert");
      g.nodes.push(n);
      g.wires = g.wires.filter(([, d]) => d !== "strips.Main");
      g.wires.push(["vca.Out", "insert.In"], ["insert.Out", "strips.Main"]);
      verify(g);
      assert(resolve(g).has("insert"));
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
      const m = impulse(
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
        m.setInput("In", +(i === 0));
        m.step();
        const ol = m.outL("Out");
        const or = m.outR("Out");
        l += i * ol;
        r += i * or;
        le += ol;
        re += or;
      }
      assert(Math.abs(l - (sr * 45) / bpm) < 1e-6 && Math.abs(r - (sr * 40) / bpm) < 1e-6);
      assert(Math.abs(le - 1) < 1e-6 && Math.abs(re - 1) < 1e-6);
      m.destroy();
    }
  }
  const test = impulse("syncdelay", 48000, 120, {
    Left: index("1/8"),
    Right: index("1/8"),
    Feedback: 0.5,
    Cross: 1,
  });
  test.setStereo("In", 1, 0);
  test.step();
  test.setStereo("In", 0, 0);
  for (let i = 1; i <= 24000; i++) {
    test.step();
    if (i === 12000) {
      assert.equal(test.outL("Out"), 1);
      assert.equal(test.outR("Out"), 0);
    }
  }
  assert.equal(test.outL("Out"), 0);
  assert(Math.abs(test.outR("Out") - 0.5) < 1e-12);
  test.setHost("host.bpm", 60);
  for (let i = 0; i < 1000; i++) test.step();
  test.setStereo("In", 1, 0);
  test.step();
  test.setStereo("In", 0, 0);
  for (let i = 0; i < 24000; i++) test.step();
  assert(test.outL("Out") >= 1);
  test.destroy();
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
