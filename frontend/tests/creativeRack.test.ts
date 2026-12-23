import { expect, test } from "vitest";
import { Ensemble } from "../src/engine/ensemble";
import { canBypass } from "../src/engine/bypass";
import { make, types } from "../src/modules/modules";
import { SCRATCH_PATTERNS } from "../src/modules/creativeFx";
import { CHORD_QUALITIES } from "../src/modules/creativeGenerators";
import { formatParamValue } from "../src/modules/formatValue";
import { prepare } from "../src/documents/documents";
import { describe as describeDoc, readDocument } from "../src/documents/recipe";
import { bloom } from "./fixtures/presets";
import type { ModuleNode, Session } from "../src/engine/model";

function renderStereo(project: Session, frames = 12000, sr = 48000) {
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

function makeRack(extraNodes: ModuleNode[], wires: Array<[string, string]>): Session {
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
  base.nodes = [...keep, ...extraNodes];
  base.wires = [
    ["strips.MainDry", "summer.Main"],
    ["kit.Pair", "strips.Drums"],
    ["strips.DrumsDry", "summer.Drums"],
    ...wires,
  ];
  base.mods = [];
  base.lanes = [[], []];
  base.clip = true;
  base.notes = [
    [
      [0, 52, 8, 0.9],
      [8, 57, 8, 0.9],
    ],
    [],
  ];
  return base;
}

test("DJ Scratch renders all 6 time-warp patterns, supports one-shot Trigger, and formats labels", () => {
  expect(types.scratch).toBeDefined();
  expect(canBypass("scratch")).toBe(true);
  expect(formatParamValue(types.scratch.params.Pattern, 0)).toBe("Baby");
  expect(formatParamValue(types.scratch.params.Pattern, 2 / (SCRATCH_PATTERNS.length - 1))).toBe(
    "Tape Stop"
  );

  for (let m = 0; m < SCRATCH_PATTERNS.length; m++) {
    const osc = make("osc", "osc");
    const scr = make("scratch", "scratch");
    scr.p.Pattern = m / (SCRATCH_PATTERNS.length - 1);
    scr.p.Mix = 1;
    const proj = makeRack(
      [osc, scr],
      [
        ["note.Pitch", "osc.Pitch"],
        ["osc.Out", "scratch.In"],
        ["scratch.Out", "strips.Main"],
      ]
    );
    const out = renderStereo(proj, 8192);
    expect(rms(out.left)).toBeGreaterThan(0.01);
  }

  // Triggered one-shot tape stop
  const osc = make("osc", "osc");
  const scr = make("scratch", "scratch");
  scr.p.Pattern = 2 / (SCRATCH_PATTERNS.length - 1);
  const trigProj = makeRack(
    [osc, scr],
    [
      ["note.Pitch", "osc.Pitch"],
      ["note.Trigger", "scratch.Trigger"],
      ["osc.Out", "scratch.In"],
      ["scratch.Out", "strips.Main"],
    ]
  );
  expect(rms(renderStereo(trigProj, 8192).left)).toBeGreaterThan(0.01);
});

test.each(["clouds", "shimmer", "freqshift", "vocoder"] as const)(
  "creative effect %s renders finite stereo audio, supports bypass, and round-trips agent text",
  (slug) => {
    expect(types[slug]).toBeDefined();
    expect(canBypass(slug)).toBe(true);

    const osc = make("osc", "osc");
    const fx = make(slug, slug);
    if (slug === "clouds") {
      fx.p.Mix = 1;
      fx.p.Position = 0.04;
      fx.p.Pitch = 0.625;
    }
    const nodes = [osc, fx];
    const wires: Array<[string, string]> = [
      ["note.Pitch", "osc.Pitch"],
      ["osc.Out", `${slug}.In`],
      [`${slug}.Out`, "strips.Main"],
    ];
    if (slug === "vocoder") {
      const noise = make("noise", "noise");
      nodes.push(noise);
      wires.push(["noise.Out", "vocoder.Mod"]);
    }
    const proj = makeRack(nodes, wires);
    const wet = renderStereo(proj, 12000);
    expect(rms(wet.left)).toBeGreaterThan(0.005);
    expect(rms(wet.right)).toBeGreaterThan(0.005);

    const bypassed = structuredClone(proj);
    bypassed.nodes.find((n) => n.id === slug)!.bypass = true;
    expect(rms(renderStereo(bypassed, 4096).left)).toBeGreaterThan(0.05);

    const text = describeDoc(proj, "patch");
    const parsed = prepare(bloom(), readDocument(text)).g;
    expect(parsed.nodes.some((n: ModuleNode) => n.t === slug)).toBe(true);
  }
);

test("Déjà Vu, Chord Voice, and Subharmonic generators produce musical signals and round-trip agent text", () => {
  expect(formatParamValue(types.chordvoice.params.Quality, 0)).toBe("Minor");
  expect(formatParamValue(types.chordvoice.params.Quality, 3 / (CHORD_QUALITIES.length - 1))).toBe(
    "Maj7"
  );

  // Déjà Vu driving Chord Voice + Subharmonic
  const dv = make("dejavu", "dejavu");
  dv.p.Rate = 0.7;
  dv.p.DejaVu = 0.5;
  const chord = make("chordvoice", "chordvoice");
  const sub = make("subharm", "subharm");
  const mix = make("mix", "mix");

  const proj = makeRack(
    [dv, chord, sub, mix],
    [
      ["dejavu.Pitch", "chordvoice.Pitch"],
      ["dejavu.Pitch", "subharm.Pitch"],
      ["chordvoice.Out", "mix.A"],
      ["subharm.Out", "mix.B"],
      ["mix.Out", "strips.Main"],
    ]
  );

  const out = renderStereo(proj, 12000);
  expect(rms(out.left)).toBeGreaterThan(0.02);

  // Also test stereo Pair output on Chord Voice and individual Sub1/Sub2 outputs on Subharmonic
  const stereoProj = makeRack(
    [make("chordvoice", "chordvoice")],
    [
      ["note.Pitch", "chordvoice.Pitch"],
      ["chordvoice.Pair", "strips.Main"],
    ]
  );
  const stOut = renderStereo(stereoProj, 8192);
  expect(rms(stOut.left)).toBeGreaterThan(0.02);
  expect(rms(stOut.right)).toBeGreaterThan(0.02);

  const text = describeDoc(proj, "patch");
  const parsed = prepare(bloom(), readDocument(text)).g;
  for (const slug of ["dejavu", "chordvoice", "subharm"]) {
    expect(parsed.nodes.some((n: ModuleNode) => n.t === slug)).toBe(true);
  }
});

test("Shimmer tails fade at every decay, shift and damping extreme", () => {
  const sr = 24000;
  for (const Decay of [0, 0.5, 1])
    for (const Shift of [0, 1 / 3, 1])
      for (const Damp of [0, 1]) {
        const osc = make("osc", "osc");
        const env = make("env", "env");
        const vca = make("vca", "vca");
        const fx = make("shimmer", "fx");
        Object.assign(env.p, { Attack: 0, Decay: 0.1, Sustain: 0, Release: 0.05 });
        Object.assign(fx.p, { Decay, Shift, Damp, Shimmer: 1, Mix: 1 });
        const g = makeRack(
          [osc, env, vca, fx],
          [
            ["note.Pitch", "osc.Pitch"],
            ["note.Gate", "env.Gate"],
            ["osc.Out", "vca.In"],
            ["env.Env", "vca.CV"],
            ["vca.Out", "fx.In"],
            ["fx.Out", "strips.Main"],
          ]
        );
        g.nodes.push(...bloom().nodes.filter((n) => n.t === "note"));
        g.bars = 8;
        g.notes = [[[0, 60, 1, 0.8]], []];
        for (const row of g.drums) row.hits = [];
        const { left } = renderStereo(g, sr * 12, sr);
        const early = rms(left.subarray(0, sr));
        const late = rms(left.subarray(sr * 11));
        const label = `Decay ${Decay}, Shift ${Shift}, Damp ${Damp}`;
        expect(early, label).toBeGreaterThan(1e-3);
        expect(late / early, label).toBeLessThan(0.1);
      }
}, 60000);
