import { describe, expect, test } from "vitest";
import {
  BINARY_ADD,
  BINARY_MUL,
  MOD_SRC_BIPOLAR,
  OP_CONST_S1,
  OP_CONST_V4,
  OP_REDUCE_V4_TO_S1,
  OP_SPLAT_S1_TO_V4,
  OP_STATE_READ_V4,
  OP_STATE_WRITE_V4,
  OP_VOICE_INDEX_V4,
  POLARITY_NATIVE,
  PROGRAM_MAGIC,
  REDUCE_SUM,
  S1_BINARY_BASE,
  SEG_POLY_SAMPLE,
  SEG_SHARED_SAMPLE,
  SEG_SHARED_TICK16,
  TAPER_LINEAR,
  UNARY_SIN_TURNS,
  V4_BINARY_BASE,
  V4_UNARY_BASE,
} from "../src/audio/wasmAbi";
import { DspKernelHandle } from "../src/audio/wasmInstance";
import { TracedGraphRuntime } from "../src/engine/dsp/compiler";
import { collectReferencedExternals, getTracedRegistry } from "../src/engine/dsp/partSignals";
import type { CompiledProgramTape } from "../src/engine/dsp/types";
import type { Patch } from "../src/engine/model";
import { make } from "../src/modules/modules";

const TICK_OPS = [OP_CONST_S1, 1, 3, S1_BINARY_BASE + BINARY_MUL, 0, 0, 5];

const POLY_SAMPLE_OPS = [
  OP_VOICE_INDEX_V4,
  0,
  OP_CONST_V4,
  1,
  3,
  V4_BINARY_BASE + BINARY_ADD,
  0,
  1,
  0,
  OP_CONST_V4,
  1,
  3,
  V4_BINARY_BASE + BINARY_MUL,
  0,
  1,
  0,
  OP_STATE_READ_V4,
  0,
  0,
  1,
  V4_BINARY_BASE + BINARY_ADD,
  1,
  0,
  2,
  OP_STATE_WRITE_V4,
  0,
  0,
  2,
  V4_UNARY_BASE + UNARY_SIN_TURNS,
  2,
  3,
  OP_SPLAT_S1_TO_V4,
  0,
  4,
  V4_BINARY_BASE + BINARY_MUL,
  3,
  4,
  5,
];

const SHARED_SAMPLE_OPS = [OP_REDUCE_V4_TO_S1, 5, REDUCE_SUM, 7];

function buildEightVoiceSineProgram(stateKeyLo: number): {
  words: Uint32Array;
  consts: Float64Array;
} {
  const consts = new Float64Array([0.0, 1.0, 0.25, 0.01, 0.5, 1.0, 1.0, 0.0, 1.0]);
  const modFlags = (POLARITY_NATIVE << 16) | (MOD_SRC_BIPOLAR << 8);
  const words = new Uint32Array([
    PROGRAM_MAGIC,
    1,
    1,
    6,
    8,
    8,
    7,
    7,
    1,
    stateKeyLo,
    0x0000cafe,
    1,
    4,
    0,
    0,
    TAPER_LINEAR,
    0,
    1,
    2,
    0,
    4,
    1,
    0,
    1,
    0,
    modFlags,
    6,
    0,
    5,
    6,
    7,
    8,
    3,
    SEG_SHARED_TICK16,
    1,
    0,
    0,
    2,
    ...TICK_OPS,
    SEG_POLY_SAMPLE,
    0,
    0,
    11,
    ...POLY_SAMPLE_OPS,
    SEG_SHARED_SAMPLE,
    0,
    0,
    1,
    ...SHARED_SAMPLE_OPS,
  ]);
  return { words, consts };
}

function buildPolyParityPatch(): Patch {
  const fmt = make("formant", "fmt1");
  const env = make("env", "env1");
  const flt = make("filter", "flt1");
  flt.analog = { on: true, circuit: "ota", tol: 0.25, drift: 0.2, warmth: 0.5, track: 0.5 };
  const lfo = make("lfo", "lfo1");
  const dly = make("delay", "dly1");
  const rev = make("reverb", "rev1");
  const instOut = make("instout", "out1");
  return {
    name: "ParityBench",
    lanes: [],
    poly: 3,
    nodes: [fmt, env, flt, lfo, dly, rev, instOut],
    wires: [
      ["note.Pitch", "fmt1.Pitch"],
      ["note.Gate", "env1.Gate"],
      ["note.Trigger", "env1.Trigger"],
      ["fmt1.Out", "flt1.In"],
      ["flt1.Out", "dly1.In"],
      ["dly1.Out", "rev1.In"],
      ["rev1.Out", "out1.In"],
    ],
    mods: [
      { src: "lfo1.Out", dest: "flt1.Cutoff", depth: 0.35, curve: 0 },
      { src: "env1.Out", dest: "flt1.Res", depth: 0.2, curve: 0 },
    ],
  };
}

function drivePolyVoices(rt: TracedGraphRuntime, activeCount: number): void {
  const notes = [48, 55, 60];
  for (let lane = 0; lane < 3; lane++) {
    const on = lane < activeCount ? 1 : 0;
    rt.writeExternalVoice("note.Pitch", lane, notes[lane]);
    rt.writeExternalVoice("note.Gate", lane, on);
    rt.writeExternalVoice("note.Trigger", lane, on);
  }
}

function verifyBlockVsScalarQuantum(
  rtBlock: TracedGraphRuntime,
  rtScalar: TracedGraphRuntime,
  tapeBlock: CompiledProgramTape,
  tapeScalar: CompiledProgramTape,
  activeCount: number,
  idleMask: number
): void {
  const kBlock = rtBlock.ensureKernel();
  const kScalar = rtScalar.ensureKernel();
  drivePolyVoices(rtBlock, activeCount);
  drivePolyVoices(rtScalar, activeCount);
  kBlock.setLaneIdleMask(idleMask);
  kScalar.setLaneIdleMask(idleMask);

  const blkL = new Float32Array(128);
  const blkR = new Float32Array(128);
  rtBlock.render(blkL, blkR);
  const watchBlk = Float64Array.from(kBlock.watchStreamView(128));

  const smpL = new Float32Array(128);
  const smpR = new Float32Array(128);
  const watchSmp = new Float64Array(128 * 4);
  const oneL = new Float32Array(1);
  const oneR = new Float32Array(1);
  for (let f = 0; f < 128; f++) {
    rtScalar.render(oneL, oneR);
    smpL[f] = oneL[0];
    smpR[f] = oneR[0];
    watchSmp.set(kScalar.watchStreamView(1), f * 4);
  }

  let maxAudioDiff = 0;
  let peak = 0;
  for (let f = 0; f < 128; f++) {
    peak = Math.max(peak, Math.abs(blkL[f]), Math.abs(blkR[f]));
    maxAudioDiff = Math.max(maxAudioDiff, Math.abs(blkL[f] - smpL[f]), Math.abs(blkR[f] - smpR[f]));
  }
  let maxWatchDiff = 0;
  for (let i = 0; i < watchBlk.length; i++) {
    maxWatchDiff = Math.max(maxWatchDiff, Math.abs(watchBlk[i] - watchSmp[i]));
  }

  expect(peak).toBeGreaterThan(1e-3);
  expect(maxAudioDiff).toBeLessThan(1e-6);
  expect(maxWatchDiff).toBeLessThan(1e-11);
  expect(
    Math.abs(kBlock.regsS1View()[tapeBlock.outLReg] - kScalar.regsS1View()[tapeScalar.outLReg])
  ).toBeLessThan(1e-11);
  expect(
    Math.abs(
      kBlock.regsS1View()[tapeBlock.signalRegs.get("lfo1.Out")!.reg] -
        kScalar.regsS1View()[tapeScalar.signalRegs.get("lfo1.Out")!.reg]
    )
  ).toBeLessThan(1e-11);
}

describe("DSP Rust WASM hyperkernel Phase 1 (VFD2 multi-group SIMD)", () => {
  test("runs 8-voice (2-group) SIMD math, updates params/mods live, and retains state across re-trace", () => {
    const kernel = new DspKernelHandle(48000);
    try {
      const prog = buildEightVoiceSineProgram(0x1234);
      kernel.loadProgram(prog.words, prog.consts);

      const left = new Float32Array(128);
      const right = new Float32Array(128);
      kernel.renderInto(left, right);

      const peakBefore = Math.max(...left.map(Math.abs));
      expect(peakBefore).toBeGreaterThan(0.1);
      expect(left[127]).toBeCloseTo(right[127], 6);

      kernel.setParam(0, 0.9);
      const leftLoud = new Float32Array(128);
      const rightLoud = new Float32Array(128);
      kernel.renderInto(leftLoud, rightLoud);
      const peakAfter = Math.max(...leftLoud.map(Math.abs));
      expect(peakAfter).toBeGreaterThan(peakBefore * 2.5);
      expect(kernel.effectiveParamsView()[0]).toBeCloseTo(0.9, 12);

      kernel.regsS1View()[6] = 0.2;
      kernel.setModDepth(0, 0.5);
      kernel.renderInto(leftLoud, rightLoud);
      expect(kernel.modActivityView()[0]).toBeCloseTo(0.1, 12);
      expect(kernel.effectiveParamsView()[0]).toBe(1.0);

      // Group 0 reg 2 is at offset 2*4 = 8; Group 1 reg 2 is at offset (6 + 2)*4 = 32
      const v4Snap = Float64Array.from(kernel.regsV4View());
      kernel.loadProgram(prog.words, prog.consts);
      const oneL = new Float32Array(1);
      const oneR = new Float32Array(1);
      kernel.renderInto(oneL, oneR);
      const v4Next = kernel.regsV4View();
      expect(v4Next[8]).toBeCloseTo(v4Snap[8] + 0.01 * 0.01, 12);
      expect(v4Next[35]).toBeCloseTo(v4Snap[35] + 7.01 * 0.01, 12);

      kernel.uploadSlab(1, 48000, new Float32Array([0.25, -0.25]), new Float32Array([0.5, -0.5]));
      kernel.freeSlab(1);
    } finally {
      kernel.destroy();
    }
  });
});

describe("DSP Rust WASM hyperkernel superword block parity & O(1) live bindings", () => {
  test("maintains 128-frame block vs 1-frame sample parity across poly voices, tick16, ZDF filter, delay/reverb, watchStream, and O(1) live param tweaks", () => {
    const patch = buildPolyParityPatch();
    const opts = {
      activeLanes: 3,
      allowSpeaker: true,
      registry: getTracedRegistry(),
      externalInputs: collectReferencedExternals(patch),
    };
    const rtBlock = new TracedGraphRuntime(44100);
    const rtScalar = new TracedGraphRuntime(44100);
    try {
      const tapeBlock = rtBlock.compile(patch, opts);
      const tapeScalar = rtScalar.compile(patch, opts);
      expect(rtBlock.retraceCount).toBe(1);

      const fmtReg = tapeBlock.signalRegs.get("fmt1.Out")!.reg;
      const fltReg = tapeBlock.signalRegs.get("flt1.Out")!.reg;
      const lfoReg = tapeBlock.signalRegs.get("lfo1.Out")!.reg;
      const watchTriples = new Uint32Array([
        1,
        fmtReg,
        0,
        1,
        fltReg,
        0,
        0,
        lfoReg,
        0,
        0,
        tapeBlock.outLReg,
        0,
      ]);
      const endSyncPairs = new Uint32Array([1, fltReg, 0, lfoReg, 0, tapeBlock.outLReg]);
      rtBlock.ensureKernel().configureWatchStream(watchTriples, 128);
      rtScalar.ensureKernel().configureWatchStream(watchTriples, 1);
      rtBlock.ensureKernel().configureEndSync(endSyncPairs);
      rtScalar.ensureKernel().configureEndSync(endSyncPairs);

      verifyBlockVsScalarQuantum(rtBlock, rtScalar, tapeBlock, tapeScalar, 1, 0xe);
      verifyBlockVsScalarQuantum(rtBlock, rtScalar, tapeBlock, tapeScalar, 3, 0x8);

      const beforeL = new Float32Array(128);
      const beforeR = new Float32Array(128);
      rtBlock.render(beforeL, beforeR);
      expect(rtBlock.setKnob("flt1", "Cutoff", 0.92)).toBe(true);
      rtBlock.setModDepth(0, -0.45);
      expect(rtBlock.setAnalog("flt1", { on: true, warmth: 0.95 }, true)).toBe(true);

      const afterL = new Float32Array(128);
      const afterR = new Float32Array(128);
      rtBlock.render(afterL, afterR);
      let deltaEnergy = 0;
      for (let f = 0; f < 128; f++) deltaEnergy += Math.abs(afterL[f] - beforeL[f]);
      expect(deltaEnergy).toBeGreaterThan(1e-2);
      expect(rtBlock.retraceCount).toBe(1);
    } finally {
      rtBlock.destroy();
      rtScalar.destroy();
    }
  });
});
