import { describe, expect, test } from "vitest";
import { make } from "../src/modules/modules";
import { checkProject } from "../src/documents/validation";
import { starterSession } from "../src/editor/starter";
import { Ensemble } from "../src/engine/ensemble";
import { describe as describeDoc, readDocument } from "../src/documents/recipe";
import { prepare } from "../src/documents/documents";
import { signature as audioSignature } from "../src/audio/updates";
import { isHiddenCompChild, visibleMixSlots } from "../src/modules/patchUtilities";
import type { ModuleNode, Session } from "../src/engine/model";

function freshSession(): Session {
  const s = starterSession();
  s.notes[0] = [
    [0, 48, 8, 0.85],
    [0, 55, 8, 0.8],
    [0, 60, 8, 0.75],
  ];
  return s;
}

function renderPeak(session: Session, frames = 8192): number {
  const engine = new Ensemble(48000);
  engine.running = true;
  engine.set(structuredClone(session));
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  engine.render(l, r);
  let peak = 0;
  for (let i = 0; i < frames; i++) {
    expect(Number.isFinite(l[i])).toBe(true);
    expect(Number.isFinite(r[i])).toBe(true);
    peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  }
  return peak;
}

function replaceMainModules(session: Session, nodes: ModuleNode[], wires: [string, string][]) {
  const keep = session.nodes.filter((n) => ["strips", "summer", "kit"].includes(n.t) || n.section);
  const consoleWires = session.wires.filter(([a, b]) => {
    const idA = a.split(".")[0];
    const idB = b.split(".")[0];
    return keep.some((k) => k.id === idA) && keep.some((k) => k.id === idB) && b !== "strips.Main";
  });
  session.nodes = [...keep, ...nodes];
  session.wires = [...consoleWires, ...wires];
  session.mods = [];
  session.lanes = [[], []];
  session.generator = {};
  session.generators = [];
}

describe("combo modules (osc3, envvca, envfilter, fadelfo)", () => {
  test("compile and render finite polyphonic audio with analog + unison", () => {
    const session = freshSession();
    const osc3 = make("osc3", "osc3");
    osc3.analog = { on: true, tol: 0.4, drift: 0.3, warmth: 0.5 };
    osc3.local = { count: 2, cents: 14 };
    const envfilter = make("envfilter", "envfilter");
    envfilter.analog = { on: true, circuit: "Ladder", tol: 0.3, drift: 0.2, warmth: 0.4 };
    const envvca = make("envvca", "envvca");
    const fadelfo = make("fadelfo", "fadelfo");

    replaceMainModules(
      session,
      [osc3, envfilter, envvca, fadelfo],
      [
        ["note.Pitch", "osc3.Pitch"],
        ["osc3.Out", "envfilter.In"],
        ["note.Gate", "envfilter.Gate"],
        ["note.Pitch", "envfilter.Pitch"],
        ["envfilter.Out", "envvca.In"],
        ["note.Gate", "envvca.Gate"],
        ["note.Velocity", "envvca.Vel"],
        ["note.Gate", "fadelfo.Gate"],
        ["fadelfo.Out", "envfilter.CV"],
        ["envvca.Out", "strips.Main"],
      ]
    );
    session.settings.voices = 4;

    checkProject(session);
    expect(renderPeak(session)).toBeGreaterThan(0.02);
  });
});

describe("dynamic 8-channel Signal Mix", () => {
  test("backfills legacy 3-channel mix and grows visible slots dynamically up to 8", () => {
    const session = freshSession();
    const mixNode = make("mix", "mix_11111111");
    mixNode.p = { A: 0.6, B: 0.4, C: 0.2 };
    session.nodes.push(mixNode);
    checkProject(session);

    expect(mixNode.p.A).toBeCloseTo(0.6, 5);
    expect(mixNode.p.H).toBeCloseTo(0.5, 5);
    expect(visibleMixSlots(mixNode, session)).toEqual(["A", "B"]);

    const src = session.nodes.find((n) => n.t === "osc")!.id + ".Out";
    session.wires.push([src, "mix_11111111.A"]);
    expect(visibleMixSlots(mixNode, session)).toEqual(["A", "B"]);

    session.wires.push([src, "mix_11111111.B"]);
    expect(visibleMixSlots(mixNode, session)).toEqual(["A", "B", "C"]);

    session.wires.push([src, "mix_11111111.G"]);
    expect(visibleMixSlots(mixNode, session)).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);

    session.wires.push([src, "mix_11111111.H"]);
    expect(visibleMixSlots(mixNode, session)).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
  });

  test("sums all 8 channels cleanly in DSP", () => {
    const session = freshSession();
    const osc = make("osc", "osc");
    const mix = make("mix", "mix");
    mix.p = { A: 0.5, B: 0.5, C: 0.5, D: 0.5, E: 0.5, F: 0.5, G: 0.5, H: 0.5 };
    replaceMainModules(
      session,
      [osc, mix],
      [
        ["note.Pitch", "osc.Pitch"],
        ["osc.Out", "mix.A"],
        ["osc.Out", "mix.H"],
        ["mix.Out", "strips.Main"],
      ]
    );
    checkProject(session);
    expect(renderPeak(session)).toBeGreaterThan(0.05);
  });
});

describe("module free-text description & 2D Component grouping", () => {
  test("validates desc <= 40 chars, round-trips Agent Text, and skips DSP recompile", () => {
    const session = freshSession();
    const target = session.nodes.find((n: ModuleNode) => n.t === "osc")!;
    const sigBefore = audioSignature(session);
    target.desc = "pre filter sum";
    checkProject(session);
    expect(audioSignature(session)).toBe(sigBefore);

    const text = describeDoc(session, "project");
    expect(text).toContain('desc "pre filter sum"');
    const parsed = prepare(freshSession(), readDocument(text)).g;
    const parsedTarget = parsed.nodes.find((n: ModuleNode) => n.t === "osc")!;
    expect(parsedTarget.desc).toBe("pre filter sum");

    target.desc = "x".repeat(41);
    expect(() => checkProject(session)).toThrow();
  });

  test("compin + compout + member modules route acyclically and round-trip Agent Text", () => {
    const session = freshSession();
    const compIn = make("compin", "compin");
    compIn.desc = "Lead Voice";
    const compOut = make("compout", "compout");
    compOut.comp = compIn.id;
    const osc = make("osc", "osc");
    osc.comp = compIn.id;
    const flt = make("filter", "filter");
    flt.comp = compIn.id;

    replaceMainModules(
      session,
      [compIn, compOut, osc, flt],
      [
        ["note.Pitch", "compin.L1In1"],
        ["compin.L1Out", "osc.Pitch"],
        ["osc.Out", "filter.In"],
        ["filter.Out", "compout.L1In1"],
        ["compout.L1Out", "strips.Main"],
      ]
    );

    checkProject(session);
    expect(isHiddenCompChild(session, compIn)).toBe(false);
    expect(isHiddenCompChild(session, compOut)).toBe(true);
    expect(isHiddenCompChild(session, osc)).toBe(true);
    expect(renderPeak(session)).toBeGreaterThan(0.05);

    const text = describeDoc(session, "project");
    const parsed = prepare(freshSession(), readDocument(text)).g;
    const parsedOsc = parsed.nodes.find((n: ModuleNode) => n.t === "osc")!;
    const parsedOut = parsed.nodes.find((n: ModuleNode) => n.t === "compout")!;
    expect(parsedOsc.comp).toBe(parsedOut.comp);
    expect(renderPeak(parsed)).toBeGreaterThan(0.05);
  });
});
