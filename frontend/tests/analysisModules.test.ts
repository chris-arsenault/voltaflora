import { describe, expect, test } from "vitest";
import { Publisher } from "../src/audio/updates";
import { checkProject } from "../src/documents/validation";
import { starterSession } from "../src/editor/starter";
import { muxNodeToShared } from "../src/editor/voiceMux";
import { Ensemble } from "../src/engine/ensemble";
import type { ModuleNode, Session } from "../src/engine/model";
import { resolve } from "../src/engine/voices";
import { ensureKit } from "../src/library/kit";
import { make } from "../src/modules/modules";
import { norm } from "../src/engine/values";
import { SPECTRUM_SIZE } from "../src/audio/spectrum";
import { types } from "../src/modules/modules";

function binLevelAt(hz: number) {
  const band = make("band", "band");
  band.p.Bin = norm(types.band.params.Bin, Math.round((hz * SPECTRUM_SIZE) / 48000));
  return band;
}
import { Rack } from "./workletHarness";

function makeWorkletRig(session: Session) {
  (globalThis as Record<string, unknown>).sampleRate = 48000;
  ensureKit(session);
  const r = new Rack();
  const pub = new Publisher();
  const conn = {
    context: { sampleRate: 48000 },
    port: { postMessage: (data: unknown) => r.port.onmessage({ data }) },
  };
  let lastReport: unknown[] = [];
  r.port.postMessage = (msg: unknown) => {
    lastReport = structuredClone(msg) as unknown[];
  };
  pub.send(conn as never, session);
  r.port.onmessage({ data: { mode: 0, run: true } });
  const buf = [new Float32Array(128), new Float32Array(128)];
  const step = (blocks = 16) => {
    for (let i = 0; i < blocks; i++) r.process([], [buf]);
    return lastReport;
  };
  return { r, pub, conn, step };
}

function maxAbs(arr: ArrayLike<number> | undefined): number {
  if (!arr) return 0;
  let peak = 0;
  for (let i = 0; i < arr.length; i++) peak = Math.max(peak, Math.abs(arr[i]));
  return peak;
}

function readLiveAnalysis(report: unknown[]) {
  const traces = report[2] as Record<string, { trace?: Float64Array }>;
  const display = report[13] as {
    panels: Record<string, { ports: Record<string, { data?: Float32Array; value?: number }> }>;
  };
  return {
    scope: maxAbs(traces.scope?.trace),
    buffer: maxAbs(display.panels.buffer?.ports.Frame?.data),
    spectrum: maxAbs(display.panels.spectrum?.ports.Bins?.data),
    band: display.panels.band?.ports.Level?.value ?? 0,
  };
}

describe("analysis modules (scope, buffer, spectrum, band)", () => {
  test("live wiring on a 1-voice patch updates scope, buffer, spectrum, and band without resending display.ids", () => {
    const session = starterSession();
    session.settings.voices = 1;
    session.notes[0] = [[0, 60, 16, 0.9]];
    session.nodes.push(
      make("scope", "scope"),
      make("buffer", "buffer"),
      make("spectrum", "spectrum"),
      binLevelAt(261.63)
    );

    const { r, pub, conn, step } = makeWorkletRig(session);
    r.port.onmessage({
      data: { display: { ids: ["scope", "buffer", "spectrum", "band"], probe: null } },
    });
    step(16);

    session.wires.push(
      ["vca.Out", "scope.In"],
      ["vca.Out", "buffer.In"],
      ["buffer.Frame", "spectrum.Frame"],
      ["spectrum.Bins", "band.Bins"]
    );
    pub.send(conn as never, session);

    const live = readLiveAnalysis(step(144));
    expect(live.scope).toBeGreaterThan(0.02);
    expect(live.buffer).toBeGreaterThan(0.02);
    expect(live.spectrum).toBeGreaterThan(0.005);
    expect(live.band).toBeGreaterThan(0.001);
  });

  test("auto-sums polyphonic chords (including non-zero voices) and accepts stereo inputs", () => {
    const session = starterSession();
    session.settings.voices = 4;
    session.notes[0] = [
      [0, 48, 0.1, 0.5],
      [0.25, 67, 12, 0.9],
    ];
    const osc = session.nodes.find((n: ModuleNode) => n.t === "osc")!;
    session.nodes.find((n: ModuleNode) => n.t === "env")!.p.Release = 0.01;
    const scope = make("scope", "scope");
    scope.scope = "shared";
    session.nodes.push(
      make("reverb", "reverb"),
      scope,
      make("spectrum", "spectrum"),
      binLevelAt(392),
      make("buffer", "buffer")
    );
    session.wires.push(
      [osc.id + ".Out", "scope.In"],
      ["vca.Out", "reverb.In"],
      ["reverb.Out", "spectrum.In"],
      ["vca.Out", "band.In"],
      ["vca.Out", "buffer.In"]
    );

    checkProject(session);
    const poly = resolve(session);
    expect(["spectrum", "band", "buffer", "scope"].some((id) => poly.has(id))).toBe(false);

    const { r, step } = makeWorkletRig(session);
    r.port.onmessage({
      data: { display: { ids: ["scope", "buffer", "spectrum", "band"], probe: null } },
    });
    const live = readLiveAnalysis(step(140));
    expect(live.scope).toBeGreaterThan(0.05);
    expect(live.buffer).toBeGreaterThan(0.02);
    expect(live.spectrum).toBeGreaterThan(0.002);
    expect(live.band).toBeGreaterThan(0.0005);
  });
});

describe("one-click voice muxing (muxNodeToShared)", () => {
  test("inserts matching reducers on polyphonic inputs and switches target module to Shared", () => {
    const session = starterSession();
    session.settings.voices = 4;
    const flt = make("filter", "filter");
    session.nodes.push(flt);
    session.wires = session.wires.filter(([, dst]) => dst !== "strips.Main");
    session.wires.push(
      ["vca.Out", "filter.In"],
      ["env.Env", "filter.CV"],
      ["filter.Out", "strips.Main"]
    );
    checkProject(session);
    expect(resolve(session).has("filter")).toBe(true);

    let seq = 1;
    const { inserted, nextGraph } = muxNodeToShared(
      session,
      "filter",
      (t) => `${t}_${String(seq++).padStart(8, "0")}`
    );

    expect(inserted.map((n) => n.t).sort()).toEqual(["voicereduce", "voicesum"]);
    expect(nextGraph.nodes.find((n) => n.id === "filter")?.scope).toBe("shared");
    expect(resolve(nextGraph).has("filter")).toBe(false);

    const engine = new Ensemble(48000);
    engine.running = true;
    engine.set(nextGraph as Session);
    const l = new Float32Array(4096);
    const r = new Float32Array(4096);
    engine.render(l, r);
    expect(maxAbs(l)).toBeGreaterThan(0.02);
  });
});

test.each(["shared", "voice"] as const)(
  "Granular Cloud sustains a captured waveform and reschedules grains when scrubbed (%s)",
  (scope) => {
    const session = starterSession();
    session.notes[0] = [[0, 60, 16, 0.9]];
    const cloud = make("clouds", "cloud");
    cloud.scope = "voice";
    cloud.p.Position = 0.08;
    cloud.p.Spread = 0;
    cloud.p.Density = 0.9;
    cloud.p.Mix = 1;
    session.nodes.push(cloud);
    const output = session.wires.find(
      ([source, target]) => source === "vca.Out" && target === "strips.Main"
    )!;
    output[0] = "cloud.Out";
    session.wires.push(["vca.Out", "cloud.In"]);
    const graph =
      scope === "shared"
        ? (muxNodeToShared(session, "cloud", (type) => type).nextGraph as Session)
        : session;
    const { r, pub, conn, step } = makeWorkletRig(graph);
    r.port.onmessage({ data: { display: { ids: ["cloud"], probe: null } } });
    const read = (blocks: number) => {
      const display = step(blocks)[13] as {
        panels: {
          cloud: {
            cloud: {
              head: number;
              frozen: boolean;
              peaks: Float32Array;
              grains: Array<{ start: number }>;
            };
          };
        };
      };
      return display.panels.cloud.cloud;
    };

    const live = read(140);
    expect(live.head).toBeGreaterThan(0.1);
    expect(maxAbs(live.peaks)).toBeGreaterThan(0.02);
    expect(live.grains.length).toBeGreaterThan(2);
    pub.knob(conn as never, "cloud", "Freeze", 1);
    const held = read(16);
    expect(held.frozen).toBe(true);

    pub.knob(conn as never, "cloud", "Position", 0.14);
    const scrubbed = read(64);
    expect(scrubbed.head).toBe(held.head);
    expect(scrubbed.peaks).toEqual(held.peaks);
    expect(scrubbed.grains.length).toBeGreaterThan(2);
    for (const grain of scrubbed.grains) {
      expect(grain.start).toBeCloseTo((held.head - 0.14 + 1) % 1, 4);
    }

    pub.knob(conn as never, "cloud", "Density", 0);
    expect(read(64).grains).toHaveLength(0);
    pub.knob(conn as never, "cloud", "Freeze", 0);
    const resumed = read(16);
    expect(resumed.frozen).toBe(false);
    expect(resumed.head).toBeGreaterThan(held.head);
    expect(resumed.peaks).not.toEqual(held.peaks);
  }
);
