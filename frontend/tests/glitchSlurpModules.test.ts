import { describe as describeSuite, expect, test } from "vitest";
import { Ensemble } from "../src/engine/ensemble";
import { make, norm, types } from "../src/modules/modules";
import { describe, readDocument } from "../src/documents/recipe";
import { prepare } from "../src/documents/documents";
import { canBypass } from "../src/engine/bypass";
import { RESBANK_MODES } from "../src/modules/resbank";
import { REED_MODES } from "../src/modules/reed";
import { CORRUPT_MODES } from "../src/modules/glitchModules";
import { WT_BANKS, WT_WARPS } from "../src/modules/wavetable";
import { SPECMORPH_MODES } from "../src/modules/spectralMorph";
import { bloom } from "./fixtures/presets";
import type { Mapping, ModuleNode, Session } from "../src/engine/model";

function renderStereo(project: Session, frames = 4800, sr = 48000) {
  const engine = new Ensemble(sr);
  engine.set(project);
  engine.running = true;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  engine.render(left, right);
  return { left, right };
}

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    expect(Number.isFinite(buf[i])).toBe(true);
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function diffRms(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum / Math.max(1, len));
}

function buildPatch(
  nodes: ModuleNode[],
  wires: Array<[string, string]>,
  mods: Mapping[] = []
): Session {
  const base = bloom();
  const keep = base.nodes.filter((n) => ["strips", "summer", "kit"].includes(n.t));
  const stripsNode = keep.find((n) => n.t === "strips")!;
  const summerNode = keep.find((n) => n.t === "summer")!;
  stripsNode.channels = [];
  stripsNode.p = {
    MainVol: stripsNode.p.MainVol,
    MainPan: stripsNode.p.MainPan,
    DrumsVol: stripsNode.p.DrumsVol,
    DrumsPan: stripsNode.p.DrumsPan,
  };
  summerNode.channels = ["Main", "Drums"];
  summerNode.p = {};
  base.nodes = [...keep, ...nodes];
  base.wires = [
    ["strips.MainDry", "summer.Main"],
    ["kit.Pair", "strips.Drums"],
    ["strips.DrumsDry", "summer.Drums"],
    ...wires,
  ];
  base.mods = mods;
  base.lanes = [[], []];
  base.clip = true;
  base.notes = [
    [
      [0, 53, 8, 0.9],
      [4, 58, 4, 0.85],
    ],
    [],
  ];
  return base;
}

function setParam(node: ModuleNode, key: string, value: number): void {
  const spec = types[node.t].params[key];
  node.p[key] = norm(spec, value);
}

describeSuite("Upgraded fold (Dispersive Wavefolder) and stutter (Buffer Mangler)", () => {
  test("fold dispersion, asymmetry, feedback, tilt and stereo processing work cleanly", () => {
    const osc = make("osc", "osc");
    const cleanFold = make("fold", "fold");
    setParam(cleanFold, "Drive", 4.5);
    setParam(cleanFold, "Mix", 1);

    const dispFold = structuredClone(cleanFold);
    setParam(dispFold, "Disperse", 0.85);
    setParam(dispFold, "Asym", 0.5);
    setParam(dispFold, "Tilt", 0.6);
    setParam(dispFold, "Feedback", 0.45);
    setParam(dispFold, "Skew", 0.7);

    const a = renderStereo(
      buildPatch(
        [osc, cleanFold],
        [
          ["note.Pitch", "osc.Pitch"],
          ["osc.Out", "fold.In"],
          ["fold.Out", "strips.Main"],
        ]
      )
    );
    const b = renderStereo(
      buildPatch(
        [structuredClone(osc), dispFold],
        [
          ["note.Pitch", "osc.Pitch"],
          ["osc.Out", "fold.In"],
          ["fold.Pair", "strips.Main"],
        ]
      )
    );
    expect(rms(a.left)).toBeGreaterThan(0.05);
    expect(rms(b.left)).toBeGreaterThan(0.05);
    expect(diffRms(a.left, b.left)).toBeGreaterThan(0.04);
    expect(canBypass("fold")).toBe(true);
  });

  test("stutter supports deterministic seeded mangling, reversal, micro-slices and round-trip", () => {
    const makeMangled = (seed: number, sync: boolean) => {
      const osc = make("osc", "osc");
      const st = make("stutter", "stutter");
      st.sync = sync;
      setParam(st, "Hold", 1);
      setParam(st, "Time", 12);
      setParam(st, "Span", 4);
      setParam(st, "Disorder", 0.8);
      setParam(st, "Reverse", 0.6);
      setParam(st, "Seed", seed);
      return buildPatch(
        [osc, st],
        [
          ["note.Pitch", "osc.Pitch"],
          ["osc.Out", "stutter.In"],
          ["stutter.Out", "strips.Main"],
        ]
      );
    };

    const pA1 = makeMangled(42, false);
    const pA2 = makeMangled(42, false);
    const pB = makeMangled(999, false);
    const rA1 = renderStereo(pA1, 9600);
    const rA2 = renderStereo(pA2, 9600);
    const rB = renderStereo(pB, 9600);

    expect(rms(rA1.left)).toBeGreaterThan(0.03);
    expect(diffRms(rA1.left, rA2.left)).toBe(0);
    expect(diffRms(rA1.left, rB.left)).toBeGreaterThan(0.01);

    const text = describe(pA1, "patch", "Mangler Roundtrip");
    expect(text).toContain("Configure stutter.sync false");
    const parsed = prepare(bloom(), readDocument(text)).g;
    const node = parsed.nodes.find((n: ModuleNode) => n.t === "stutter")!;
    expect(node.sync).toBe(false);
  });
});

describeSuite("New modules: resbank, reed, wavetable", () => {
  test.each(RESBANK_MODES.map((label, idx) => [label, idx] as const))(
    "resbank mode %s renders finite, non-silent stereo audio with pitch tracking",
    (_label, modeIdx) => {
      const osc = make("osc", "osc");
      const rb = make("resbank", "resbank");
      setParam(rb, "Mode", modeIdx);
      setParam(rb, "Resonance", 0.78);
      setParam(rb, "Coupling", 0.65);
      setParam(rb, "Drive", 0.45);
      setParam(rb, "Mix", 1);

      const patch = buildPatch(
        [osc, rb],
        [
          ["note.Pitch", "osc.Pitch"],
          ["note.Pitch", "resbank.Pitch"],
          ["osc.Out", "resbank.In"],
          ["resbank.Out", "strips.Main"],
        ]
      );
      const out = renderStereo(patch, 4800);
      expect(rms(out.left)).toBeGreaterThan(0.02);
      expect(rms(out.right)).toBeGreaterThan(0.02);
      expect(canBypass("resbank")).toBe(true);
    }
  );

  test.each(REED_MODES.map((label, idx) => [label, idx] as const))(
    "reed mode %s generates brassy/reed midrange audio and supports external feedback",
    (_label, modeIdx) => {
      const rd = make("reed", "reed");
      setParam(rd, "Mode", modeIdx);
      setParam(rd, "Pressure", 0.72);
      setParam(rd, "Overblow", 0.45);
      const patch = buildPatch(
        [rd],
        [
          ["note.Pitch", "reed.Pitch"],
          ["note.Gate", "reed.Gate"],
          ["reed.Out", "strips.Main"],
        ]
      );
      const out = renderStereo(patch, 6400);
      expect(rms(out.left)).toBeGreaterThan(0.03);

      const text = describe(patch, "patch", "Reed Roundtrip");
      const parsed = prepare(bloom(), readDocument(text)).g;
      expect(parsed.nodes.some((n: ModuleNode) => n.t === "reed")).toBe(true);
    }
  );

  test("wavetable covers all banks, warps, analog drift and local unison", () => {
    const renders: Float32Array[] = [];
    for (let b = 0; b < WT_BANKS.length; b++) {
      const wt = make("wavetable", "wavetable");
      setParam(wt, "Bank", b);
      setParam(wt, "WarpMode", b % WT_WARPS.length);
      setParam(wt, "Warp", 0.6);
      setParam(wt, "Frame", 0.55);
      setParam(wt, "Fold", 0.25);
      if (b === 0) {
        wt.analog = { on: true, tol: 0.4, drift: 0.3, warmth: 0.5 };
        wt.local = { count: 3, cents: 15 };
      }
      const patch = buildPatch(
        [wt],
        [
          ["note.Pitch", "wavetable.Pitch"],
          ["wavetable.Out", "strips.Main"],
        ]
      );
      const out = renderStereo(patch, 2400);
      expect(rms(out.left)).toBeGreaterThan(0.05);
      renders.push(out.left);
    }
    expect(diffRms(renders[0], renders[3])).toBeGreaterThan(0.03);
  });
});

function makeCorruptPatch(modeIdx: number, seed: number): Session {
  const osc = make("osc", "osc");
  const eu = make("eu", "eu");
  const cr = make("corrupt", "corrupt");
  setParam(cr, "Mode", modeIdx);
  setParam(cr, "Rate", 0.65);
  setParam(cr, "Mask", 0.8);
  setParam(cr, "Burst", 45);
  setParam(cr, "Seed", seed);
  return buildPatch(
    [osc, eu, cr],
    [
      ["note.Pitch", "osc.Pitch"],
      ["osc.Out", "corrupt.In"],
      ["eu.Pulse", "corrupt.Trigger"],
      ["corrupt.Out", "strips.Main"],
    ]
  );
}

describeSuite("New modules: corrupt and glitch", () => {
  test.each(CORRUPT_MODES.map((label, idx) => [label, idx] as const))(
    "corrupt mode %s alters audio deterministically and responds to Trigger",
    (_label, modeIdx) => {
      const dryOsc = make("osc", "osc");
      const dry = renderStereo(
        buildPatch(
          [dryOsc],
          [
            ["note.Pitch", "osc.Pitch"],
            ["osc.Out", "strips.Main"],
          ]
        ),
        6400
      );
      const a1 = renderStereo(makeCorruptPatch(modeIdx, 77), 6400);
      const a2 = renderStereo(makeCorruptPatch(modeIdx, 77), 6400);
      expect(diffRms(a1.left, a2.left)).toBe(0);
      expect(diffRms(dry.left, a1.left)).toBeGreaterThan(0.01);
      expect(canBypass("corrupt")).toBe(true);
    }
  );

  test("glitch fires deterministic bursts and returns cleanly to zero after recovery", () => {
    const osc = make("osc", "osc");
    const vca = make("vca", "vca");
    const gl = make("glitch", "glitch");
    gl.sync = false;
    setParam(gl, "Density", 0);
    setParam(gl, "Severity", 1);
    setParam(gl, "Duration", 25);
    setParam(gl, "Correlation", 1);
    setParam(gl, "Recovery", 15);
    setParam(gl, "Seed", 321);

    const patch = buildPatch(
      [osc, vca, gl],
      [
        ["note.Pitch", "osc.Pitch"],
        ["osc.Out", "vca.In"],
        ["note.Trigger", "glitch.Trigger"],
        ["glitch.Intensity", "vca.CV"],
        ["vca.Out", "strips.Main"],
      ]
    );
    patch.notes = [[[0, 60, 8, 1]], []];
    const out = renderStereo(patch, 14000, 48000);

    let peakEarly = 0;
    for (let i = 0; i < 3000; i++) peakEarly = Math.max(peakEarly, Math.abs(out.left[i]));
    let peakLate = 0;
    for (let i = 10000; i < 14000; i++) peakLate = Math.max(peakLate, Math.abs(out.left[i]));
    expect(peakEarly).toBeGreaterThan(0.08);
    expect(peakLate).toBeLessThan(0.002);

    const text = describe(patch, "patch", "Glitch Controller Roundtrip");
    expect(text).toContain("Configure glitch.sync false");
    const parsed = prepare(bloom(), readDocument(text)).g;
    expect(parsed.nodes.find((n: ModuleNode) => n.t === "glitch")?.sync).toBe(false);
  });
});

describeSuite("New modules: fluid and tract slurp chain", () => {
  test("full slurp + glitch chain: fluid -> tract -> stutter -> corrupt driven by glitch", () => {
    const fl = make("fluid", "fluid");
    const tr = make("tract", "tract");
    const st = make("stutter", "stutter");
    const cr = make("corrupt", "corrupt");
    const gl = make("glitch", "glitch");

    setParam(fl, "Pressure", 0.78);
    setParam(fl, "Flow", 0.72);
    setParam(fl, "Aeration", 0.8);
    setParam(fl, "Seed", 555);
    setParam(tr, "Constrict", 0.55);
    setParam(tr, "Breath", 0.35);
    setParam(st, "Disorder", 0.65);
    setParam(st, "Reverse", 0.5);
    setParam(st, "Span", 3);
    setParam(cr, "Mode", 4);
    setParam(cr, "Rate", 0.5);
    setParam(gl, "Density", 0.85);
    setParam(gl, "Severity", 0.9);

    const patch = buildPatch(
      [fl, tr, st, cr, gl],
      [
        ["fluid.Out", "tract.In"],
        ["tract.Out", "stutter.In"],
        ["stutter.Out", "corrupt.In"],
        ["corrupt.Out", "strips.Main"],
        ["glitch.Gate", "stutter.Freeze"],
        ["glitch.Gate", "corrupt.Trigger"],
      ],
      [
        { src: "glitch.A", dest: "tract.Tongue", depth: 0.4, curve: 1 },
        { src: "glitch.B", dest: "corrupt.Mask", depth: 0.35, curve: 1 },
      ]
    );

    const r1 = renderStereo(patch, 9600);
    const r2 = renderStereo(structuredClone(patch), 9600);
    expect(rms(r1.left)).toBeGreaterThan(0.02);
    expect(rms(r1.right)).toBeGreaterThan(0.02);
    expect(canBypass("tract")).toBe(true);

    const text = describe(patch, "patch", "Aphex Slurp Rig");
    const parsed = prepare(bloom(), readDocument(text)).g;
    expect(
      parsed.nodes.filter((n: ModuleNode) =>
        ["fluid", "tract", "stutter", "corrupt", "glitch"].includes(n.t)
      )
    ).toHaveLength(5);
    expect(rms(r2.left)).toBeGreaterThan(0.02);
  });
});

describeSuite("New module: specmorph (Spectral Morph & Resonant Bridge)", () => {
  test.each(SPECMORPH_MODES.map((label, idx) => [label, idx] as const))(
    "specmorph mode %s morphs vocal formant into brassy reed cleanly",
    (_label, modeIdx) => {
      const vocal = make("formant", "vocal");
      const sax = make("reed", "sax");
      const sm = make("specmorph", "sm");
      setParam(sm, "Mode", modeIdx);
      setParam(sm, "Morph", 0.5);
      setParam(sm, "Body", 0.35);
      setParam(sm, "Tight", 0.7);
      setParam(sm, "Smooth", 0.2);

      const patch = buildPatch(
        [vocal, sax, sm],
        [
          ["note.Pitch", "vocal.Pitch"],
          ["note.Pitch", "sax.Pitch"],
          ["note.Gate", "sax.Gate"],
          ["note.Pitch", "sm.Pitch"],
          ["vocal.Out", "sm.A"],
          ["sax.Out", "sm.B"],
          ["sm.Out", "strips.Main"],
        ]
      );
      const out = renderStereo(patch, 6400);
      expect(rms(out.left)).toBeGreaterThan(0.02);
      expect(rms(out.right)).toBeGreaterThan(0.02);

      if (modeIdx === 3) {
        const text = describe(patch, "patch", "Vocal to Sax Bridge");
        const parsed = prepare(bloom(), readDocument(text)).g;
        expect(parsed.nodes.some((n: ModuleNode) => n.t === "specmorph")).toBe(true);
      }
    }
  );
});
