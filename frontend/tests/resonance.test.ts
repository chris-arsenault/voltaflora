import { test } from "vitest";
import { types } from "../src/modules/modules";
import assert from "node:assert/strict";
import { traceModule } from "./traceModule";

test("resonance", async () => {
  function voice(t: string, sr: number) {
    const inputs: Record<string, true> = {};
    for (const k of Object.keys(types[t].inputs)) inputs[k] = true;
    const m = traceModule(t, { inputs, sr });
    if ("Velocity" in inputs) m.setInput("Velocity", 1);
    if ("Pitch" in inputs) m.setInput("Pitch", 57);
    return { m, inputNames: Object.keys(inputs), outputNames: Object.keys(types[t].outputs) };
  }
  for (const t of ["string", "membrane", "cavity"]) {
    for (const sr of [22050, 44100, 48000, 96000]) {
      let peak = 0,
        tail = 0,
        dc = 0;
      for (const mode of ["strike", "abuse", "sustain", "feedback"]) {
        const { m, inputNames, outputNames } = voice(t, sr);
        let sum = 0,
          avg = 0,
          max = 0;
        m.setParam("Decay", 0.32);
        for (let i = 0; i < sr * 2; i++) {
          const on = i < sr * 0.5;
          m.setInput("Strike", +(i === 0));
          if (mode === "abuse" && on) {
            m.setParam("Decay", 16);
            m.setParam("Drive", 6);
            m.setParam("Tuning", 1);
            for (const k of inputNames)
              if (!["Pitch", "Velocity", "Gate", "Strike", "In"].includes(k))
                m.setInput(k, Math.sin(0.086 * i));
            m.setInput("Pitch", [0, 24, 69, 110, 127][Math.floor(i / 197) % 5]);
            const geom = Math.floor(i / 1207) % 4;
            if ("Geometry" in types[t].params) m.setParam("Geometry", geom);
            if ("Shape" in types[t].params) m.setParam("Shape", geom % 2);
            m.setInput("In", Math.sin(1.1 * i) * 14);
            m.setInput("Strike", +(i % 247 === 0));
          } else if (mode === "sustain" && on) {
            m.setParam("Type", 6);
            m.setInput("Gate", 1);
            m.setInput("In", 0.5 * Math.sin((2 * Math.PI * 220 * i) / sr));
          } else if (mode === "feedback" && on) m.setInput("In", m.out("Out") * 3);
          if (!on) {
            m.setInput("Gate", 0);
            m.setInput("In", 0);
            m.setParam("Decay", 0.15);
            m.setInput("Pitch", 57);
          }
          m.step();
          for (const k of outputNames) assert(Math.abs(m.out(k)) <= 1);
          const out = m.out("Out");
          if (on) {
            sum += out ** 2;
            avg += out;
            max = Math.max(max, Math.abs(out));
          }
          if (i > sr * 1.95) tail = Math.max(tail, Math.abs(out));
        }
        assert(sum > 0.000001, t + " silent " + mode);
        peak = Math.max(peak, max);
        dc = Math.max(dc, Math.abs((avg * 2) / sr));
        m.destroy();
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
      { m } = voice(t, sr);
    m.setParam("Decay", 12);
    m.setParam("Damping", 0);
    let onset = 0,
      late = 0,
      last = 0;
    for (let i = 0; i < sr * 17; i++) {
      m.setInput("Strike", +(i === 0));
      m.step();
      const v = Math.abs(m.out("Out"));
      if (i < sr * 0.2) onset = Math.max(onset, v);
      if (i > sr * 10) late = Math.max(late, v);
      if (i > sr * 16) last = Math.max(last, v);
      assert(Number.isFinite(v) && v < 1);
    }
    console.log(t, "12s decay, onset / 10s / 16s peaks", onset, late, last);
    assert(onset > 0.01 && late < 0.02 && last < 0.001);
    for (const array of [m.state.line, m.state.mX, m.state.mY])
      if (array)
        assert(
          Array.from(array as ArrayLike<number>).every(
            (x) => Number.isFinite(x) && Math.abs(x) < 0.003
          )
        );
    m.destroy();
  }
  for (const t of ["string", "membrane", "cavity", "exciter"]) {
    for (let type = 0; type <= 6; type++) {
      const { m } = voice(t, 48000);
      m.setParam("Type", type);
      let peak = 0;
      for (let i = 0; i < 48000; i++) {
        m.setInput("Gate", +(i < 24000));
        m.setInput("Strike", +(i === 0));
        m.step();
        peak = Math.max(peak, Math.abs(m.out("Out")));
      }
      assert(peak > 1e-5 && peak <= 1.5, t + " excitation " + type + " " + peak);
      m.destroy();
    }
  }
  console.log("Passed seven excitation modes for all bodies and standalone excitation.");
  // Estimate pitch from the phase advance of two Hann-windowed projections.
  for (const t of ["string", "cavity", "membrane"]) {
    let worst = 0;
    for (const midi of [36, 57, 81, 93]) {
      const sr = 48000,
        f = 440 * 2 ** ((midi - 69) / 12),
        { m } = voice(t, sr);
      m.setInput("Pitch", midi);
      const phase = [];
      for (let block = 0; block < 2; block++) {
        let a = 0,
          b = 0;
        for (let i = 0; i < 12000; i++) {
          const frame = block * 12000 + i;
          m.setInput("Strike", +(frame === 0));
          m.step();
          const w = m.out("Out") * (1 - Math.cos((2 * Math.PI * i) / 12000)),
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
      m.destroy();
    }
    console.log(t, "max tuning deviation", worst.toFixed(3), "cents");
    assert(worst < 2);
  }
  for (const t of ["formant", "vector", "distortion", "additive"]) {
    const { m } = voice(t, 48000);
    for (const pitch of [24, 69, 100, 123]) {
      m.setInput("Pitch", pitch);
      let sum = 0;
      for (let i = 0; i < 4800; i++) {
        m.setInput("Sync", +(i === 0));
        if (t === "vector") {
          m.setParam("X", i / 4800);
          m.setParam("Y", 1 - i / 4800);
        }
        if (t === "formant") m.setParam("Vowel", i / 4800);
        if (t === "distortion") m.setParam("Bend", i / 4800);
        if (t === "additive") {
          m.setParam("Partials", 64);
          m.setParam("Stretch", i / 4800);
        }
        m.step();
        const out = m.out("Out");
        assert(Number.isFinite(out) && Math.abs(out) < 1.6);
        sum += out ** 2;
      }
      assert(sum > 0.01);
    }
    m.destroy();
  }
  console.log("Passed oscillator sweeps over bass, midrange and upper register.");
});
