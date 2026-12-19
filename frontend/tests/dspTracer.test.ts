import { describe, expect, test } from "vitest";
import { REDUCE_EQUAL_POWER } from "../src/audio/wasmAbi";
import { TracedGraphRuntime, type TracedRegistryEntry } from "../src/engine/dsp/compiler";
import type { Expr, ParamExpr } from "../src/engine/dsp/types";
import type { Patch } from "../src/engine/model";

function scalar(port: { kind: string }): Expr {
  return port as Expr;
}

const TEST_REGISTRY: Record<string, TracedRegistryEntry> = {
  osc: {
    def: {
      name: "Oscillator",
      color: "#8ce4b4",
      inputs: { Pitch: ["pitch"], FM: ["audio", "cv"] },
      outputs: { Out: "audio" },
      defaults: { Pitch: 60 },
      params: {
        Tune: [-24, 24, 0, "st"],
        Level: [0, 1, 0.8, "%"],
      },
      description: "Traced test oscillator",
      prepare: () => () => {},
    },
    trace(ctx) {
      const { dsp, p, r, sr } = ctx;
      // Static type assertion: ParamExpr intentionally has NO .value or numeric operator access in TS!
      const checkOpaque = (param: ParamExpr) => {
        // @ts-expect-error ParamExpr must not expose a trace-time .value getter
        const _badVal: unknown = param.value;
        // @ts-expect-error ParamExpr must not allow JS arithmetic baking at trace time
        const _badMath: unknown = param + 1;
        return [_badVal, _badMath];
      };
      checkOpaque(p.Tune);

      const analog = ctx.analog(false);
      const phase = ctx.state("phase", 0);
      const pitch = scalar(r.Pitch);
      const fm = scalar(r.FM);
      const semi = dsp`${pitch} + ${p.Tune} + 12 * ${fm}`;
      const step = dsp`min(0.46, (440 * exp2((${semi} - 69) / 12)) / ${sr})`;
      const nextPhase = dsp`(${phase.read()} + ${step}) % 1`;
      phase.write(nextPhase);
      const raw = dsp`sinTurns(${nextPhase}) * ${p.Level}`;
      const warm = dsp`tanh(${raw} * (1 + 1.2 * ${analog.warmth}))`;
      ctx.setOutput("Out", dsp`${analog.on} > 0.5 ? ${warm} : ${raw}`);
    },
  },
  lfo: {
    def: {
      name: "LFO",
      color: "#83d7ed",
      inputs: {},
      outputs: { Out: "cv" },
      params: {
        Rate: [0.1, 40, 5, "Hz", 0, "log"],
        Depth: [0, 1, 1, "%"],
      },
      description: "Traced shared LFO",
      prepare: () => () => {},
    },
    trace(ctx) {
      const { dsp, p, sr } = ctx;
      const ph = ctx.state("phase", 0);
      const next = dsp`(${ph.read()} + ${p.Rate} / ${sr}) % 1`;
      ph.write(next);
      ctx.setOutput("Out", dsp`sinTurns(${next}) * ${p.Depth}`);
    },
  },
  voicesum: {
    def: {
      name: "Voice Sum",
      color: "#ffd083",
      inputs: { In: ["audio"] },
      outputs: { Out: "audio" },
      params: {},
      description: "Equal-power voice sum",
      prepare: () => () => {},
    },
    trace(ctx) {
      ctx.setOutput("Out", ctx.reduceVoices(scalar(ctx.r.In), REDUCE_EQUAL_POWER));
    },
  },
  fold: {
    def: {
      name: "Wavefolder",
      color: "#ffae78",
      inputs: { In: ["audio"] },
      outputs: { Out: "audio" },
      params: {
        Drive: [1, 12, 3, "×"],
        Mix: [0, 1, 1, "%"],
      },
      description: "Shared wavefolder supporting live 6 ms bypass",
      prepare: () => () => {},
    },
    trace(ctx) {
      const { dsp, p, r } = ctx;
      const x = scalar(r.In);
      const wrapped = dsp`(${x} * ${p.Drive} + 1) % 4`;
      const folded = dsp`1 - abs(${wrapped} - 2)`;
      ctx.setOutput("Out", dsp`lerp(${x}, ${folded}, ${p.Mix})`);
    },
  },
  out: {
    def: {
      name: "Output",
      color: "#8ce4b4",
      inputs: { In: ["audio"] },
      outputs: {},
      params: { Level: [0, 1, 0.8, "%"] },
      description: "Sink output",
      prepare: () => () => {},
    },
    trace(ctx) {
      const { dsp, p, r } = ctx;
      const sig = dsp`${scalar(r.In)} * ${p.Level}`;
      ctx.addSink(sig, sig);
    },
  },
};

function makeCrossFmPatch(): Patch {
  return {
    name: "Cross FM Tracer Test",
    bpm: 120,
    meter: [4, 4],
    bars: 1,
    settings: { voices: 4, unison: 1 },
    lanes: [[], []],
    nodes: [
      { id: "oscA", t: "osc", p: { Tune: 0.5, Level: 0.5 } },
      { id: "oscB", t: "osc", p: { Tune: 0.75, Level: 0.4 } },
      { id: "lfo1", t: "lfo", p: { Rate: 0.5, Depth: 1.0 } },
      { id: "vsum", t: "voicesum", p: {}, method: 0 },
      { id: "fold1", t: "fold", p: { Drive: 0.4, Mix: 1.0 }, bypass: false },
      { id: "out1", t: "out", p: { Level: 0.5 } },
    ],
    wires: [
      ["note.Pitch", "oscA.Pitch"],
      ["note.Pitch", "oscB.Pitch"],
      // Cyclic 2-oscillator cross-FM SCC loop!
      ["oscB.Out", "oscA.FM"],
      ["oscA.Out", "oscB.FM"],
      ["oscA.Out", "vsum.In"],
      ["vsum.Out", "fold1.In"],
      ["fold1.Out", "out1.In"],
    ],
    mods: [{ src: "lfo1.Out", dest: "fold1.Drive", depth: 0.25, curve: 1 }],
  } as unknown as Patch;
}

describe("TypeScript symbolic dsp math tracer & SCC compiler (Phase 2)", () => {
  test("compiles cyclic cross-FM + 4-voice SIMD + shared FX, mutates params/mods/bypass/analog with 0 retraces, and preserves state on cable edit", () => {
    const rt = new TracedGraphRuntime(48000);
    try {
      const patch = makeCrossFmPatch();
      const compileOpts = {
        activeLanes: 4,
        registry: TEST_REGISTRY,
        externalInputs: { "note.Pitch": { domain: "pitch", poly: true } },
      };
      rt.compile(patch, compileOpts);
      expect(rt.retraceCount).toBe(1);

      // Drive 4-voice chord C3, E3, G3, B3
      [48, 52, 55, 59].forEach((midi, lane) => rt.writeExternalVoice("note.Pitch", lane, midi));

      const left = new Float32Array(256);
      const right = new Float32Array(256);
      rt.render(left, right);
      const initialPeak = Math.max(...left.map(Math.abs));
      expect(initialPeak).toBeGreaterThan(0.05);

      // 1. Live knob turn mutates audio stream in place WITHOUT re-tracing!
      expect(rt.setKnob("out1", "Level", 1.0)).toBe(true);
      const loudL = new Float32Array(256);
      const loudR = new Float32Array(256);
      rt.render(loudL, loudR);
      const loudPeak = Math.max(...loudL.map(Math.abs));
      expect(loudPeak).toBeGreaterThan(initialPeak * 1.7);
      expect(rt.retraceCount).toBe(1);

      // 2. Live modulation depth, analog emulation toggle, bypass ramp, and automation baseline all incur 0 retraces
      rt.setModDepth(0, 0.75);
      expect(rt.setAnalog("oscA", { on: true, warmth: 0.85 }, false)).toBe(true);
      expect(rt.setBypass("fold1", true)).toBe(true);
      rt.setAutomationBaseline("out1.Level", true, 0.6);
      // Render 512 samples (>6 ms) so smooth bypass ramp settles cleanly without clicks
      const afterTweaksL = new Float32Array(512);
      const afterTweaksR = new Float32Array(512);
      rt.render(afterTweaksL, afterTweaksR);
      expect(Math.max(...afterTweaksL.map(Math.abs))).toBeGreaterThan(0.05);
      expect(rt.retraceCount).toBe(1);

      // 3. Structural wire edit triggers exactly 1 re-trace while retaining oscillator phases
      const rewired: Patch = {
        ...patch,
        wires: patch.wires.filter(([s, t]) => !(s === "oscB.Out" && t === "oscA.FM")),
      };
      rt.compile(rewired, compileOpts);
      expect(rt.retraceCount).toBe(2);
      [48, 52, 55, 59].forEach((midi, lane) => rt.writeExternalVoice("note.Pitch", lane, midi));
      const contL = new Float32Array(64);
      const contR = new Float32Array(64);
      rt.render(contL, contR);
      // First sample after structural re-trace should ALREADY be non-zero because oscA phase survived!
      expect(Math.abs(contL[0])).toBeGreaterThan(1e-4);
    } finally {
      rt.destroy();
    }
  });
});
