import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, types } from "../src/modules/modules";
import { Rack } from "./workletHarness";

test("sample-for-sample agreement between monitored and unmonitored Daybreak playback", async () => {
  // Exercise the actual worklet message path in 128-frame render blocks.
  const { bloom } = await import("./fixtures/presets");
  const { ensureKit } = await import("../src/library/kit");
  const { seconds } = await import("../src/sequencing/rhythm");
  const { actual } = await import("../src/modules/modules");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { combineTies } = await import("../src/sequencing/music");
  const { drawPanel, plotSignal, formatSignal, pitchLabel } =
    await import("../src/components/visualPanels");
  const { categories } = await import("../src/components/catalog");
  const send = (r: any, data: any) => r.port.onmessage({ data });
  function rig(g = bloom()) {
    ensureKit(g);
    const r = new Rack();
    r.port.postMessage = (msg: any) => (r.report = structuredClone(msg));
    send(r, { g });
    send(r, { mode: 0, run: true });
    return r;
  }
  const buf = [new Float32Array(128), new Float32Array(128)];
  function step(r: any, n = 8, inputs: any = []) {
    for (let i = 0; i < n; i++) r.process(inputs, [buf]);
    return r.report;
  }
  for (const sr of [44100, 48000]) {
    (globalThis as any).sampleRate = sr;
    const r = rig();
    send(r, { display: { ids: ["env", "vca", "complex"], probe: "note.Trigger" } });
    const steps = Math.floor((sr * seconds(r.engine.g)) / 1024);
    let last = 0,
      flashes = 0,
      lit = false;
    for (let i = 0; i < steps; i++) {
      const a = step(r),
        d = a[13],
        env = d.panels.env;
      assert.equal(d.scope.count, env.attacks);
      assert.equal(d.triggers, env.attacks);
      assert(d.scope.all && d.scope.count >= last);
      if (d.trigger && !lit) flashes++;
      lit = d.trigger;
      last = env.attacks;
      assert(d.panels.complex.ports.Out.history instanceof Float32Array);
      assert.equal(d.panels.vca.ports.Out.history.length, 512);
      if (sr === 48000 && i === 47) {
        const [newest, tail] = env.voices;
        assert.equal(newest.stage, "Release");
        assert.equal(newest.lane, 1);
        assert(newest.level > 0.17 && newest.level < 0.18 && tail.level < 0.001);
        assert(newest.began > tail.began);
      }
    }
    assert.equal(last, 7);
    assert.equal(flashes, 7);
    const saved = r.engine.pos[0];
    send(r, { focusPad: 0 });
    send(r, { mode: 1, run: true });
    const shadow = step(r);
    assert(!shadow[13].live && shadow[13].mode === 1);
    assert.deepEqual(shadow[13].pads, []);
    assert.deepEqual(shadow[9], {});
    assert.equal(r.engine.pos[0], saved);
    send(r, { focusPad: null });
    send(r, { mode: 0, run: false });
    assert.equal(step(r, 24)[13].peak, 0);
    const left = new Float32Array(128),
      right = left.slice();
    right[96] = -0.75;
    assert.equal(step(r, 8, [[left, right]])[13].peak, 0.75);
    assert.equal(buf[0][96], 0);
    assert.equal(buf[1][96], -0.75);
    send(r, { preview: { pitch: 61, velocity: 0.8 } });
    const preview = step(r)[13];
    assert(preview.preview && preview.panels.env.voices.length && preview.peak > 0);
    assert.equal(r.engine.pos[0], saved);
  }
  console.log(
    "Passed Daybreak retriggers and overlapping releases at both sample rates, scratch isolation, stopped meters and stereo previews."
  );
  {
    const g = bloom(),
      dest = "filter.Cutoff";
    g.mods = [{ src: "note.Velocity", dest, depth: 0.2, curve: 1 }];
    g.lanes[0].push({
      dest,
      points: [
        [0, 0.1],
        [1, 0.1],
      ],
      on: true,
      shape: "Linear",
    });
    g.wires.push(["env.Env", "filter.CV"]);
    g.nodes.find((n: ModuleNode) => n.t === "filter")!.p.Amount = 0.8;
    g.drums[0].hits = [0];
    g.drums[0].steps = { 0: { chance: 0 } };
    g.drums[1].hits = [0];
    g.drums[1].steps = { 0: { repeat: 3 } };
    delete g.drumPatterns;
    const r = rig(g);
    send(r, { display: { probe: "note.Pitch" } });
    const a = step(r),
      d = a[13];
    assert.equal(d.scope.voice, 0);
    assert.equal(pitchLabel(59.6), "C4");
    assert.equal(d.baselines[dest], 0.1);
    assert.equal(a[3][dest], 0.228);
    assert.equal(a[12][0], 0.128);
    assert.equal(d.panels.filter.cut, r.engine.parts[0].stacks[0].states.filter.cut);
    assert(d.panels.filter.cut > 1100 && d.panels.filter.cut < 1200);
    assert(!d.pads[0].flash && d.pads[1].flash);
    const later = step(r, 48)[13];
    assert.equal(later.pads[0].count, 0);
    assert.equal(later.pads[1].count, 3);
    console.log(
      "Passed automated modulation origins, smoothed cutoff, pitch rounding, skipped hits and real ratchet counts."
    );
  }
  {
    const { traceModule } = await import("./traceModule");
    const env = traceModule("env", {
      sr: 48000,
      params: { Attack: 10, Decay: 50, Sustain: 0.6, Release: 100, Gain: 0.5 },
      polyInputs: { Gate: { extKey: "note.Gate", domain: "gate" } },
    });
    let familyClock = 0;
    const run = (frames: number) => {
      for (let i = 0; i < frames; i++) {
        familyClock++;
        env.setHost("host.familyClock", familyClock);
        env.step();
      }
    };
    run(2048);
    assert.equal(env.state.stage, "Idle");
    env.setVoice("note.Gate", 0, 1);
    run(120);
    assert.equal(env.state.stage, "Attack");
    assert(Math.abs(Number(env.state.progress) - 0.25) < 1e-6);
    env.setVoice("note.Gate", 0, 0);
    run(120);
    assert.equal(env.state.stage, "Release");
    assert(Math.abs(Number(env.state.releaseFrom) - 0.25) < 1e-6);
    const from = env.state.a;
    env.setVoice("note.Gate", 0, 1);
    run(1);
    assert.equal(env.state.stage, "Attack");
    assert.equal(env.state.attackFrom, from);
    env.setParam("Gain", 0.2);
    run(4800);
    assert.equal(env.state.attacks, 2);
    assert.equal(env.state.stage, "Sustain");
    assert(Math.abs(env.out("Env") - 0.3) < 0.001);
    env.setVoice("note.__attack", 0, 1);
    run(1);
    env.setVoice("note.__attack", 0, 0);
    assert.equal(env.state.attacks, 3);
    assert.equal(env.state.stage, "Attack");
    assert.equal(env.state.c, 0.2);
    env.setVoice("note.Gate", 0, 0);
    run(12000);
    assert.equal(env.state.stage, "Idle");
    env.destroy();
    const origins = new Map();
    const tied = combineTies(
      [
        [15, 60, 1, 1, { id: "a", tie: true, to: "b" }],
        [16, 60, 1, 1, { id: "b" }],
      ],
      origins
    );
    assert.equal(tied.length, 1);
    assert.equal(origins.get("b"), "a");
    const g = bloom();
    g.notes[0] = [
      [0, 60, 1, 0.8, { id: "a", slur: true, to: "b" }],
      [1, 64, 2, 0.8, { id: "b" }],
    ];
    const r = rig(g),
      d = step(r, 64)[13];
    assert.equal(d.triggers, 2);
    assert.equal(d.panels.env.attacks, 1);
    assert(d.voices.some((v: any) => v.gate && v.id === "b"));
    console.log(
      "Passed gate-relative attack, early release, gain latch, retrigger, sustain, idle, tied identities and slurred note starts."
    );
  }
  {
    const g = bloom(),
      modules = Object.values<any>(categories).join(" ").split(" ");
    for (const def of Object.values<any>(types)) assert(def.display?.kind, def.name);
    for (const t of modules) if (!g.nodes.some((n: ModuleNode) => n.t === t)) g.nodes.push(make(t));
    g.wires.push(
      ["complex.Out", "buffer.In"],
      ["buffer.Frame", "spectrum.Frame"],
      ["complex.Out", "stereo.R"]
    );
    const r = rig(g);
    send(r, { display: { probe: "spectrum.Bins" } });
    const a = step(r, 16),
      d = a[13];
    assert.equal(d.scope.data.length, 8193);
    assert.equal(d.scope.binHz, 48000 / 16384);
    assert.match(formatSignal(d.scope), /Hz/);
    const frame = d.panels.buffer.ports.Frame.data;
    const expected = d.panels.complex.ports.Out.history.slice(-256);
    assert.equal(frame.length, 256);
    // Buffer auto-sums all active polyphonic voices (equal-power); verify chronological waveform shape.
    const gain = Math.sqrt(g.settings.voices);
    for (let i = 0; i < 256; i++) {
      assert(Math.abs(frame[i] - expected[i] * gain) < 1e-4);
    }
    const pair = d.panels.stereo.ports.Pair;
    assert.equal(pair.peak, 0);
    assert(pair.peakR > 0);
    assert(pair.history.every((v: any) => v === 0) && pair.right.some(Boolean));
    assert.equal(d.panels.spread.values.length, g.settings.voices);
    const check = (...args: any[]) => {
      for (const v of args) if (typeof v === "number") assert(Number.isFinite(v));
    };
    const canvas = new Proxy({} as Record<PropertyKey, any>, { get: (o, k) => o[k] ?? check });
    for (const n of g.nodes) {
      const def = types[n.t];
      if (def.display.kind === "fixed") continue;
      assert(d.panels[n.id], n.t);
      if (n.t === "sampler") continue; // Separate interactive waveform renderer.
      const chart = {
        n,
        d: def,
        col: def.color,
        w: 245,
        h: 87,
        c: canvas,
        grid: check,
        dot: check,
        line: (f: any) => {
          for (let i = 0; i <= 60; i++) check(f(i / 60));
        },
        clip: true,
        bpm: g.bpm,
      };
      for (const live of [null, d.panels[n.id]]) {
        const p = Object.fromEntries(
          Object.entries<any>(n.p).map(([k, v]) => [
            k,
            actual(def.params[k], live ? (a[3][n.id + "." + k] ?? v) : v),
          ])
        );
        drawPanel({
          ...chart,
          p,
          live,
          signals: live ? a[1] : {},
          trace: live ? a[2][n.id] : null,
          phases: live ? a[4][n.id] : null,
          phase: a[0],
        });
        for (const s of Object.values<any>(live?.ports || {})) plotSignal(chart, s, def.color);
      }
    }
    console.log(
      "Passed catalog display bindings, finite stopped and live plots, right-only stereo, chronological frames and spectrum bins."
    );
  }
  {
    const g = bloom();
    ensureKit(g);
    const copy = structuredClone(g),
      r = rig(g),
      plain = new Ensemble(sampleRate);
    plain.set(copy);
    plain.running = true;
    const left = new Float32Array(128),
      right = left.slice();
    for (const probe of ["complex.Out", "note.Gate", "note.Trigger", "vca.Out"]) {
      send(r, { display: { probe } });
      for (let i = 0; i < 16; i++) {
        step(r, 1);
        plain.render(left, right);
        assert.deepEqual(buf[0], left);
        assert.deepEqual(buf[1], right);
      }
    }
    console.log(
      "Passed sample-for-sample agreement between monitored and unmonitored Daybreak playback."
    );
  }
});
