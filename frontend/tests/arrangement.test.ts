import type { ModuleNode } from "../src/engine/model";
import { test } from "vitest";
import assert from "node:assert/strict";
import { make, types } from "../src/modules/modules";
import { Rack } from "./workletHarness";

test("audio budget calculation and missing timer fallback", async () => {
  const { RenderLoad } = await import("../src/audio/usage");
  let ms = 0;
  const meter = new RenderLoad(() => ms);
  for (let i = 0; i < 250; i++) {
    meter.begin();
    ms += 1;
    meter.end(128, 48000);
    ms += 2;
  }
  assert.equal(meter.value, 37.5);
  const unsupported = new RenderLoad(null);
  unsupported.begin();
  unsupported.end(128, 48000);
  assert.equal(unsupported.value, null);
  console.log("Passed audio budget calculation and missing timer fallback.");
});

test("independent pattern clearing, loop trimming, bar removal, reusable banks and local project recovery", async () => {
  const { bloom } = await import("./fixtures/presets");
  const { ensureKit } = await import("../src/library/kit");
  const { placePattern, removeBar } = await import("../src/views/patternStrip");
  const { recovery, scratchKey } = await import("../src/documents/recovery");
  const { patchOf } = await import("../src/documents/documents");
  const g = bloom();
  ensureKit(g);
  g.drums[0].hits = [0];
  placePattern(g, 5, 1, false);
  assert.equal(g.bars, 6);
  assert.deepEqual(g.drumPatterns.order, [1, 0, 0, 0, 0, 0]);
  placePattern(g, 5, 1, true);
  placePattern(g, 5, 0, false);
  assert.equal(g.bars, 6);
  placePattern(g, 5, 0, true);
  assert.equal(g.bars, 1);
  assert.equal(g.notes[0].length, 7);
  placePattern(g, 2, 1, true);
  placePattern(g, 3, 1, false);
  assert.deepEqual(g.patterns.order.slice(0, 4), [1, 0, 0, 1]);
  g.loop = [2, 4];
  removeBar(g, 1);
  assert.deepEqual(g.loop, [1, 3]);
  assert.equal(g.bars, 3);
  assert.deepEqual(g.drumPatterns.order.slice(0, 3), [1, 1, 0]);
  assert.equal(g.notes[0].length, 14);
  placePattern(g, 2, 0, false);
  assert.deepEqual(g.loop, [1, 2]);
  placePattern(g, 1, 0, true);
  assert.equal(g.bars, 1);
  assert(!g.loop);
  assert.deepEqual(g.drumPatterns.bank[1][0].hits, [0]);
  placePattern(g, 1, 1, false);
  const store = new Map(),
    warnings = [];
  const storage = () => ({
    getItem: (k: any) => store.get(k),
    setItem: (k: any, v: any) => store.set(k, v),
  });
  const create = () =>
    recovery(
      () => ({ g, alternate: patchOf(g), bank: "B" }),
      (msg) => warnings.push(msg),
      storage
    );
  const s = create();
  s.baseline();
  g.projectName = "Recovery";
  g.mods[0].depth = 0.27;
  s.schedule();
  s.flush();
  const copy = create().read();
  assert.equal(copy!.g.projectName, "Recovery");
  assert.equal(copy!.g.mods[0].depth, 0.27);
  assert.equal(copy!.g.bars, 2);
  assert.equal(copy!.g.notes[0].length, 14);
  assert.equal(copy!.bank, "B");
  assert(copy!.alternate);
  assert.deepEqual(copy!.g.drumPatterns, g.drumPatterns);
  assert.equal(warnings.length, 0);
  store.set(scratchKey, "bad");
  const broken = create();
  broken.read();
  broken.flush();
  assert.equal(store.get(scratchKey), "bad");
  assert.equal(warnings.length, 1);
  console.log(
    "Passed independent pattern clearing, loop trimming, bar removal, reusable banks and local project recovery."
  );
});

test("compact module descriptions and conditional voice options", async () => {
  const { scopePanel } = await import("../src/views/scopeUi");
  const detail = (t: any) => scopePanel(make(t), { wires: [] }, new Set(), 3, () => "");
  for (const t of Object.keys(types)) {
    const html = detail(t);
    assert.match(html, /scopeDescription/);
    assert.doesNotMatch(html, /canvas|data-panel|data-knob|param\./);
  }
  assert.match(detail("env"), /scope.contour/);
  assert.match(detail("complex"), /scope.count/);
  assert.doesNotMatch(detail("busclock"), /scopeSettings/);
  assert.match(detail("voiceselect"), /scope.method/);
  console.log("Passed compact module descriptions and conditional voice options.");
});

test("bar isolation, phase, drum repeats, switching and range restoration", async () => {
  const { bloom } = await import("./fixtures/presets");
  const { ensureKit } = await import("../src/library/kit");
  const { sequence, resetSequence, playbackSequence, placePattern } =
    await import("../src/views/patternStrip");
  const { Publisher } = await import("../src/audio/updates");
  const g = bloom();
  ensureKit(g);
  g.bpm = 240;
  g.notes[0] = [[0, 60, 1, 0.8]];
  g.drums[0].hits = [0];
  placePattern(g, 1, 1, false);
  placePattern(g, 1, 1, true);
  placePattern(g, 2, 1, false);
  g.loop = [0, 3];
  const original = JSON.stringify(g);
  const r = new Rack(),
    pub = new Publisher(),
    work = {
      context: { sampleRate: 48000 },
      port: { postMessage: (data: any) => r.port.onmessage({ data: structuredClone(data) }) },
    },
    send = () => pub.send(work, playbackSequence(g));
  send();
  work.port.postMessage({ mode: 0, run: true });
  const e = r.engine,
    play = (n: any) => e.render(new Float32Array(n), new Float32Array(n));
  play(60000);
  assert.equal(e.bar, 1);
  const pos = e.pos[0];
  sequence.isolate = true;
  sequence.bar = 1;
  send();
  assert.equal(e.pos[0], pos);
  const hits = e.kit[0].strikes;
  for (let j = 0; j < 8; j++) {
    play(12000);
    assert.equal(e.bar, 1);
  }
  assert.equal(e.kit[0].strikes, hits + 2);
  sequence.bar = 2;
  send();
  play(24000);
  assert.equal(e.bar, 2);
  resetSequence();
  send();
  assert.deepEqual(e.g.loop, [0, 3]);
  play(30000);
  assert.equal(e.bar, 0);
  assert.equal(JSON.stringify(g), original);
  console.log("Passed bar isolation, phase, drum repeats, switching and range restoration");
});

test("rack insertion and removal, ambiguous paths, legacy send routing, local mixers and ribbon membership", async () => {
  const { normalSend, insertEffect, bridgeEffect, hasLocalMix, addChannel, boundary, verify } =
    await import("../src/library/sketch");
  const { bloom } = await import("./fixtures/presets");
  const { padPatch } = await import("../src/library/kit");
  const { make } = await import("../src/modules/modules");
  const { ribbons } = await import("../src/editor/cables");
  const song = bloom(),
    pad = padPatch(),
    bus = padPatch("sum");
  const { ensureKit } = await import("../src/library/kit");
  ensureKit(song);
  song.kit.bus.wires = song.kit.bus.wires.filter(([, t]: any) => t !== "strips.Main");
  ensureKit(song);
  ensureKit(song);
  assert.deepEqual(
    song.kit.bus.wires.filter(([, t]: any) => t === "strips.Main"),
    [["kit.Pair", "strips.Main"]]
  );
  assert.equal(normalSend(song, "A"), true);
  assert.equal(hasLocalMix(pad), false);
  assert.equal(ribbons(pad.wires).size, 4);
  assert.equal(ribbons(pad.wires.slice(0, -2)).size, 3);
  assert.equal(
    ribbons([
      ["note.Gate", "x.Gate"],
      ["note.Trigger", "x.Trigger"],
      ["note.Pitch", "y.Pitch"],
      ["note.Velocity", "x.CV"],
    ]).size,
    0
  );
  for (const rack of [song, pad, bus]) {
    const original = rack.wires.find((w) => w[1] === "strips.Main");
    const fx = make("chorus", "test");
    assert(insertEffect(rack, fx));
    rack.nodes.push(fx);
    assert.deepEqual(bridgeEffect(rack, fx), original);
    assert(!insertEffect(rack, make("osc")));
    assert(!insertEffect(rack, make("fold", "monoOnly")));
    addChannel(rack, null, "test.Out");
    assert(hasLocalMix(rack));
    assert(!bridgeEffect(rack, fx));
    assert(!insertEffect(rack, make("reverb")));
  }
  verify(song);
  const src = boundary(song, "A", "sendin");
  song.wires.find((w) => w[1] === src.id + ".Main")![0] = "kit.Pair";
  assert(!normalSend(song, "A"));
  verify(song);
  console.log(
    "Passed rack insertion and removal, ambiguous paths, legacy send routing, local mixers and ribbon membership"
  );
});

test("inline terminal placement, reordering, patch round trip and Sequence navigation", async () => {
  const { rackOrder, reorder } = await import("../src/editor/rackLayout");
  const { boundary, strips } = await import("../src/library/sketch");
  const { bloom } = await import("./fixtures/presets");
  const { make } = await import("../src/modules/modules");
  const { describe, readDocument } = await import("../src/documents/recipe");
  const { pianoNav } = await import("../src/views/pianoRoll");
  const g = bloom(),
    src = boundary(g, "A", "sendin"),
    dst = boundary(g, "A", "sendout");
  const fx = g.nodes.find((n: ModuleNode) => n.t === "delay" && n.section),
    lfo = make("lfo");
  lfo.section = "A";
  g.nodes.push(lfo);
  const order = () => rackOrder([fx, lfo], g.wires, src, dst);
  assert.deepEqual(order(), [src, fx, dst, lfo]);
  const wires = structuredClone(g.wires),
    nodes = g.nodes.slice();
  reorder(g.nodes, order(), dst, lfo, true);
  assert.deepEqual(order(), [src, fx, lfo, dst]);
  reorder(g.nodes, order(), src, fx, true);
  assert.deepEqual(order(), [fx, src, lfo, dst]);
  assert.deepEqual(g.nodes, nodes);
  assert.deepEqual(g.wires, wires);
  const main = strips(g),
    vca = g.nodes.find((n: ModuleNode) => n.t === "vca");
  assert.deepEqual(rackOrder([vca, lfo], wires, null, main), [vca, main, lfo]);
  const patch = readDocument(describe(g, "patch")).patch;
  assert.equal(boundary(patch, "A", "sendout").rackSlot, 3);
  const nav = pianoNav(g, "");
  assert(!/Score|Generate/.test(nav) && nav.includes("Drums") && nav.includes("Piano roll"));
  console.log(
    "Passed inline terminal placement, reordering, patch round trip and Sequence navigation"
  );
});
