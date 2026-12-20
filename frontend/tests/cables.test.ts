import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, validate } from "../src/modules/modules";

test("curved routes, short leads, hidden endpoints and expression bundle ordering", async () => {
  const { bend, drape, fanOut } = await import("../src/editor/cables");
  const path = bend([
    [1, 2],
    [1, 2],
    [1, 16],
    [280, 16],
    [280, 95],
    [283, 95],
  ]);
  assert.match(path, /^M1,2 .*Q.*C.*Q.*283,95$/);
  assert.doesNotMatch(path, /NaN|Infinity/);
  assert.match(drape([10, 90], [62, 90], 21), /^M10,90 C10,118 62,118 62,90$/);
  const panel: Record<string, any> = {},
    port = (left: any) => ({ closest: () => panel, getBoundingClientRect: () => ({ left }) });
  const a = port(10),
    b = port(20),
    sockets = new Map([
      ["n", port(0)],
      ["a", a],
      ["b", b],
    ]);
  const fan = fanOut(
    [
      ["n", "b"],
      ["n", "hidden"],
      ["n", "a"],
    ],
    sockets
  );
  assert.deepEqual(fan.get(a), { i: 0, n: 2 });
  assert.deepEqual(fan.get(b), { i: 1, n: 2 });
  console.log(
    "Passed curved routes, short leads, hidden endpoints and expression bundle ordering."
  );
});

test("compatible mapping, explicit typed decoder branches, reuse, and preservation of existing paths", async () => {
  const { branches, targets, withBranch } = await import("../src/editor/cableMap");
  const { bloom } = await import("./fixtures/presets");
  const g = bloom(),
    uid = (t: any) => t + "_test";
  const [direct] = branches(g, "note.Pitch", "complex.Pitch", uid);
  assert.equal(direct.source, "note.Pitch");
  const destinations = targets(g, direct.source, "filter.In");
  assert.equal(destinations[0].id, "filter");
  assert(!destinations.some((group) => group.id === "strips"));
  const [src, dest] = g.wires.find(([s]) => s === "strips.DrumsA")!;
  const old = structuredClone(g);
  const [left, right] = branches(g, src, dest, uid);
  assert.equal(left.source, "split_test.L");
  assert.equal(right.source, "split_test.R");
  assert.equal(right.node.section, "A");
  const patch = withBranch(g, src, right);
  patch.mods = [...patch.mods, { src: right.source, dest: "filter.Cutoff", depth: -0.2, curve: 1 }];
  validate(patch);
  assert(patch.wires.some(([a, b]: any) => a === src && b === dest));
  assert.equal(branches(patch, src, dest, uid)[1].node, null);
  assert.deepEqual(g, old);
  assert.throws(
    () => validate({ ...g, mods: [{ src, dest: "filter.Cutoff", depth: 0.1, curve: 1 }] }),
    /decoder/
  );
  for (const [t, key, decoder] of [
    ["collect", "Out", "chordread"],
    ["event", "Event", "unpack"],
    ["spectrum", "Bins", "band"],
  ]) {
    const extra = { ...g, nodes: [...g.nodes, make(t)] };
    const [branch] = branches(extra, t + "." + key, "filter.In", uid);
    assert.equal(branch.node.t, decoder);
    validate(withBranch(extra, t + "." + key, branch));
  }
  const frames = {
    ...g,
    nodes: [...g.nodes, make("buffer"), make("spectrum")],
    wires: [...g.wires, ["buffer.Frame", "spectrum.Frame"]],
  };
  const [level] = branches(frames, "buffer.Frame", "spectrum.Frame", uid);
  const bins = withBranch(frames, "buffer.Frame", level);
  assert.deepEqual(bins.wires.at(-1), ["spectrum.Bins", "band_test.Bins"]);
  validate(bins);
  const excitation = {
    ...g,
    nodes: [...g.nodes, make("excite")],
    wires: [...g.wires, ["complex.Out", "excite.In"]],
  };
  const [voice] = branches(excitation, "excite.Out", "mycelium.Voices", uid);
  assert.equal(voice.source, "complex.Out");
  assert(voice.upstream);
  console.log(
    "Passed compatible mapping, explicit typed decoder branches, reuse, and preservation of existing paths."
  );
});

test("pulse capture between reports, stereo peaks, typed displays and transparent main and pad taps", async () => {
  const { cableMeter } = await import("../src/audio/cableMeter");
  const { reading } = await import("../src/components/cableDisplay");
  const cell = (domain: string, cardinality = "voice") =>
    ({ v: 0, contract: { domain, cardinality } }) as import("../src/engine/model").Signal;
  const lane = (signal: any) => ({
    signals: { out: signal },
    performance: { bus: { Gate: { v: 1 } } },
  });
  const tap = (...signals: any[]) =>
    cableMeter({ stacks: signals.map(lane) }, { key: "out", id: 17 });
  const a = cell("trigger"),
    b = cell("trigger"),
    m = tap(a, b);
  a.v = b.v = 1;
  m!.sample();
  m!.sample();
  b.v = 0;
  m!.sample();
  b.v = 1;
  m!.sample();
  a.v = b.v = 0;
  m!.sample();
  const packet = m!.read();
  assert.equal(packet!.rises, 3);
  assert.equal(packet!.peak, 1);
  assert.equal(packet!.high, 0);
  m!.sample();
  assert.equal(m!.read()!.peak, 0);
  const stereo = cell("stereo", "shared"),
    s = tap(stereo, stereo);
  stereo.l = -0.5;
  stereo.r = 0.25;
  s!.sample();
  stereo.l = 0;
  stereo.r = -1;
  s!.sample();
  const data = s!.read();
  assert.equal(data!.id, 17);
  assert.equal(data!.peak, 0.5);
  assert.equal(data!.right, 1);
  assert.equal(data!.waveR[(data!.start + 255) & 255], -1);
  assert.match(reading(data), /L -6.0.*R 0.0 dBFS/);
  const p = cell("pitch");
  p.v = 60;
  const n = tap(p);
  n!.sample();
  assert.equal(reading(n!.read()), "C4  ·  MIDI 60");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { bloom } = await import("./fixtures/presets");
  const { ensureKit } = await import("../src/library/kit");
  const g = bloom();
  ensureKit(g);
  g.drums[0].hits = [0];
  const watched = new Ensemble(48000),
    normal = new Ensemble(48000);
  for (const e of [watched, normal]) {
    e.set(structuredClone(g));
    e.running = true;
  }
  const part = watched.parts[0],
    pad = watched.kit[0].part;
  part.tap = cableMeter(part, { key: "complex.Out", id: 2 });
  pad.tap = cableMeter(pad, { key: "note.Trigger", id: 3 });
  const render = (e: any) => {
    const l = new Float32Array(2048),
      r = l.slice();
    e.render(l, r);
    return [l, r];
  };
  assert.deepEqual(render(watched), render(normal));
  assert(part.tap.read().peak > 0);
  assert(pad.tap.read().rises > 0);
  console.log(
    "Passed pulse capture between reports, stereo peaks, typed displays and transparent main and pad taps."
  );
});

test("candidate insertion, occupied module rejection, stereo and voice routing, either-end moves and no-op cancellation", async () => {
  const { bloom } = await import("./fixtures/presets");
  const { insertMenu, insertion, moveEnd } = await import("../src/editor/patchEdit");
  const { resolve } = await import("../src/engine/voices");
  const g = bloom(),
    old = structuredClone(g),
    uid = (t: any) => t + "_abcde000";
  const i = g.wires.findIndex((w) => w[1] === "filter.In");
  const choices = insertMenu(g, i, uid);
  const filter = choices.filter;
  assert(filter.fresh);
  assert.deepEqual(filter.wires.slice(i, i + 2), [
    ["complex.Out", "filter_abcde000.In"],
    ["filter_abcde000.Out", "filter.In"],
  ]);
  assert(resolve({ ...g, ...filter }).has("filter_abcde000"));
  assert(!choices.reverb);
  assert(choices.resonator);
  const send = g.wires.findIndex(([s]) => s.endsWith(".Stereo"));
  const stereo = insertMenu(g, send, uid);
  assert(stereo.stereofilter && stereo.syncdelay && !stereo.filter);
  assert.equal(stereo.stereofilter.n.section, "A");
  const occupied = g.nodes.find((n: ModuleNode) => n.t === "filter");
  assert(!insertion(g, i, occupied!));
  assert(!insertion(g, 3, occupied!));
  const loose = make("fold");
  const rack = { ...g, nodes: g.nodes.concat(loose) };
  const dropped = insertion(rack, i, loose);
  assert(!dropped!.fresh);
  assert.equal(dropped!.nodes.length, rack.nodes.length);
  assert.equal(dropped!.wires[i + 1][0], "fold.Out");
  assert.equal(moveEnd(g, i, 1, "filter.In"), null);
  assert.throws(() => moveEnd(g, i, 1, "vca.In"), /One cable/);
  assert.throws(() => moveEnd(g, i, 0, "kit.Pair"), /Incompatible/);
  assert.deepEqual(moveEnd(g, i, 1, "filter.CV")![i], ["complex.Out", "filter.CV"]);
  assert.deepEqual(moveEnd(g, i, 0, "complex.Raw")![i], ["complex.Raw", "filter.In"]);
  assert.deepEqual(g, old);
  console.log(
    "Passed candidate insertion, occupied module rejection, stereo and voice routing, either-end moves and no-op cancellation."
  );
});

test("signed and bipolar modulation ranges, live curve/depth reporting and continuous dry bypass without retriggering", async () => {
  const { bloom } = await import("./fixtures/presets");
  const { Ensemble } = await import("../src/engine/ensemble");
  const { Publisher, apply } = await import("../src/audio/updates");
  const { arcSpan } = await import("../src/components/modRings");
  assert.deepEqual(arcSpan(0.5, -0.25, "velocity"), [0.5, 0.25]);
  assert.deepEqual(arcSpan(0.75, 0.5, "cv"), [0.25, 1]);
  assert.deepEqual(arcSpan(0.5, -0.25, "pitch"), [0.75, 0.25]);
  const g = bloom(),
    e = new Ensemble(48000);
  g.mods = [
    { src: "note.Velocity", dest: "filter.Cutoff", via: "note.Gate", curve: 2, depth: -0.4 },
  ];
  const pub = new Publisher(),
    work = {
      context: { sampleRate: 48000 },
      port: {
        postMessage(msg: any) {
          const d = structuredClone(msg);
          if (d.g) e.set(d.g);
          else apply(e, d.changes);
        },
      },
    };
  pub.send(work, g);
  e.running = true;
  const block = () => e.render(new Float32Array(512), new Float32Array(512));
  block();
  const first = e.parts[0],
    h = e.monitor,
    state = h.states.filter;
  assert(Math.abs(h.modActivity[0] + 0.4 * h.signals["note.Velocity"].v ** 2) < 1e-6);
  g.nodes.find((n: ModuleNode) => n.t === "filter")!.bypass = true;
  pub.send(work, g);
  block();
  assert.equal(first, e.parts[0]);
  assert.equal(state, h.states.filter);
  assert.equal(state.dry, 1);
  assert(Math.abs(h.signals["filter.Out"].v - h.signals["complex.Out"].v) < 1e-8);
  delete g.nodes.find((n: ModuleNode) => n.t === "filter")!.bypass;
  pub.send(work, g);
  block();
  assert.equal(state.dry, 0);
  assert.notEqual(h.signals["filter.Out"].v, h.signals["complex.Out"].v);
  const { withBypass } = await import("../src/engine/bypass");
  const out: import("../src/engine/model").Signal = { v: 0, contract: { domain: "stereo" } },
    input = { v: 0.8, contract: { domain: "audio" } };
  const tick = withBypass(
    () => {
      out.l = 0;
      out.r = 0.15;
    },
    {
      n: { ...make("reverb"), bypass: true },
      host: {},
      p: {},
      r: { In: input },
      o: { Out: out },
      s: {},
      sr: 44100,
    }
  );
  tick();
  assert.equal(out.l, 0.8);
  assert.equal(out.r, 0.8);
  console.log(
    "Passed signed and bipolar modulation ranges, live curve/depth reporting and continuous dry bypass without retriggering."
  );
});
