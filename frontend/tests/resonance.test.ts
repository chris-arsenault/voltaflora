import { test } from "vitest";
import { types, make } from "../src/modules/modules";
import assert from "node:assert/strict";
test("resonance", async () => {
  function voice(t: any, sr: number) {
    const d = types[t],
      n = make(t),
      p = Object.fromEntries(Object.entries<any>(d.params).map(([k, v]) => [k, v[2]])),
      cells = (x: any) => Object.fromEntries<any>(Object.keys(x).map((k) => [k, { v: 0 }]));
    const r = cells(d.inputs),
      o = cells(d.outputs),
      s: Record<string, any> = { a: 0, b: 0, c: 0, z: 0 };
    if (r.Velocity) r.Velocity.v = 1;
    if (r.Pitch) r.Pitch.v = 57;
    return { p, r, o, s, tick: d.prepare({ n, p, r, o, s, sr, host: { signals: {} } }) };
  }
  for (const t of ["string", "membrane", "cavity"]) {
    for (const sr of [22050, 44100, 48000, 96000]) {
      let peak = 0,
        tail = 0,
        dc = 0;
      for (const mode of ["strike", "abuse", "sustain", "feedback"]) {
        const { p, r, o, tick } = voice(t, sr);
        let sum = 0,
          avg = 0,
          max = 0;
        p.Decay = 0.32;
        for (let i = 0; i < sr * 2; i++) {
          const on = i < sr * 0.5;
          r.Strike.v = +(i === 0);
          if (mode === "abuse" && on) {
            p.Decay = 16;
            p.Drive = 6;
            p.Tuning = 1;
            for (const k in r)
              if (!["Pitch", "Velocity", "Gate", "Strike", "In"].includes(k))
                r[k].v = Math.sin(0.086 * i);
            r.Pitch.v = [0, 24, 69, 110, 127][Math.floor(i / 197) % 5];
            p.Geometry = Math.floor(i / 1207) % 4;
            p.Shape = p.Geometry % 2;
            r.In.v = Math.sin(1.1 * i) * 14;
            r.Strike.v = +(i % 247 === 0);
          } else if (mode === "sustain" && on) {
            p.Type = 6;
            r.Gate.v = 1;
            r.In.v = 0.5 * Math.sin((2 * Math.PI * 220 * i) / sr);
          } else if (mode === "feedback" && on) r.In.v = o.Out.v * 3;
          if (!on) {
            r.Gate.v = r.In.v = 0;
            p.Decay = 0.15;
            r.Pitch.v = 57;
          }
          tick();
          for (const k in o) assert(Math.abs(o[k].v) <= 1);
          if (on) {
            sum += o.Out.v ** 2;
            avg += o.Out.v;
            max = Math.max(max, Math.abs(o.Out.v));
          }
          if (i > sr * 1.95) tail = Math.max(tail, Math.abs(o.Out.v));
        }
        assert(sum > 0.000001, t + " silent " + mode);
        peak = Math.max(peak, max);
        dc = Math.max(dc, Math.abs((avg * 2) / sr));
      }
      console.log(
        t,
        sr,
        "peak",
        peak.toFixed(3),
        "tail",
        tail.toExponential(2),
        "dc",
        dc.toFixed(4)
      );
      assert(tail < 0.003);
    }
  }
  // Do not force short release here. Let a high-Q body empty on its own.
  for (const t of ["string", "membrane", "cavity"]) {
    const sr = 44100,
      { p, r, s, o, tick } = voice(t, sr);
    p.Decay = 12;
    p.Damping = 0;
    let onset = 0,
      late = 0,
      last = 0;
    for (let i = 0; i < sr * 17; i++) {
      r.Strike.v = +(i === 0);
      tick();
      const v = Math.abs(o.Out.v);
      if (i < sr * 0.2) onset = Math.max(onset, v);
      if (i > sr * 10) late = Math.max(late, v);
      if (i > sr * 16) last = Math.max(last, v);
      assert(Number.isFinite(v) && v < 1);
    }
    console.log(t, "12s decay, onset / 10s / 16s peaks", onset, late, last);
    assert(onset > 0.01 && late < 0.02 && last < 0.001);
    for (const array of [s.line, s.mX, s.mY])
      if (array) assert(array.every((x: any) => Number.isFinite(x) && Math.abs(x) < 0.003));
  }
  for (const t of ["string", "membrane", "cavity", "exciter"]) {
    for (let type = 0; type <= 6; type++) {
      const { p, r, o, tick } = voice(t, 48000);
      p.Type = type;
      let peak = 0;
      for (let i = 0; i < 48000; i++) {
        r.Gate.v = +(i < 24000);
        r.Strike.v = +(i === 0);
        tick();
        peak = Math.max(peak, Math.abs(o.Out.v));
      }
      assert(peak > 1e-5 && peak <= 1.5, t + " excitation " + type + " " + peak);
    }
  }
  console.log("Passed seven excitation modes for all bodies and standalone excitation.");
  // Estimate pitch from the phase advance of two Hann-windowed projections.
  for (const t of ["string", "cavity", "membrane"]) {
    let worst = 0;
    for (const midi of [36, 57, 81, 93]) {
      const sr = 48000,
        f = 440 * 2 ** ((midi - 69) / 12),
        { o, r, tick } = voice(t, sr);
      r.Pitch.v = midi;
      const phase = [];
      for (let block = 0; block < 2; block++) {
        let a = 0,
          b = 0;
        for (let i = 0; i < 12000; i++) {
          const frame = block * 12000 + i;
          r.Strike.v = +(frame === 0);
          tick();
          const w = o.Out.v * (1 - Math.cos((2 * Math.PI * i) / 12000)),
            angle = (2 * Math.PI * frame * f) / sr;
          a += w * Math.cos(angle);
          b -= w * Math.sin(angle);
        }
        assert(Math.hypot(a, b) > 0.02);
        phase.push(Math.atan2(b, a));
      }
      const d = phase[1] - phase[0],
        hz = f + (Math.atan2(Math.sin(d), Math.cos(d)) * 2) / Math.PI;
      worst = Math.max(worst, Math.abs(1200 * Math.log2(hz / f)));
    }
    console.log(t, "max tuning deviation", worst.toFixed(3), "cents");
    assert(worst < 2);
  }
  for (const t of ["formant", "vector", "distortion", "additive"]) {
    const { r, p, o, tick } = voice(t, 48000);
    for (const pitch of [24, 69, 100, 123]) {
      r.Pitch.v = pitch;
      let sum = 0;
      for (let i = 0; i < 4800; i++) {
        r.Sync.v = +(i === 0);
        if (t === "vector") {
          p.X = i / 4800;
          p.Y = 1 - p.X;
        }
        if (t === "formant") p.Vowel = i / 4800;
        if (t === "distortion") p.Bend = i / 4800;
        if (t === "additive") {
          p.Partials = 64;
          p.Stretch = i / 4800;
        }
        tick();
        assert(Number.isFinite(o.Out.v) && Math.abs(o.Out.v) < 1.6);
        sum += o.Out.v ** 2;
      }
      assert(sum > 0.01);
    }
  }
  console.log("Passed oscillator sweeps over bass, midrange and upper register.");
});
