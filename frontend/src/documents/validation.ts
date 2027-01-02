import type { ModuleNode, Mapping } from "../engine/model";
import { checkMotion } from "../sequencing/automation";
import { canBypass } from "../engine/bypass";
import { pcm } from "../modules/percussion";
import { checkDrumPatterns } from "../sequencing/drumPatterns";
import { checkSwing } from "../sequencing/groove";
import { validSlide, validTrill, validVibrato } from "../sequencing/slides";
import { validDynamics } from "../sequencing/dynamics";
import { checkPatterns } from "../sequencing/patterns";
import { effects } from "../engine/returns";
import { migrateRoutes } from "./migration";
import {
  defaults as genDefaults,
  grids,
  parseEvery,
  rollShapes,
  scales as scaleOptions,
} from "../sequencing/music";
import { normalizeKeySpec } from "../sequencing/keyMap";
import { initial } from "../modules/synthesis";
import { validNodeId } from "../modules/moduleNames";
import { make, types, validate } from "../modules/modules";
import { signature } from "../engine/voices";
import { project } from "../engine/ensemble";
import { verify } from "../library/sketch";
import { upgrade } from "../sequencing/rhythm";

// Imported documents are data only. Keep binding keys and socket names under
// the registry's control, including modules inside reusable subgraphs.
function checkPatch(doc: any) {
  const assert = (b: any) => {
    if (!b) throw Error("Invalid patch data");
  };
  const range = (v: any, a: any, b: any) => Number.isFinite(v) && v >= a && v <= b;
  function graph(v: any) {
    const ids = new Set();
    assert(v.nodes.length <= 128);
    for (const n of v.nodes) {
      assert(
        typeof n.t === "string" && Object.hasOwn(types, n.t) && validNodeId(n) && !ids.has(n.id)
      );
      checkModule(n);
      if (n.bundle)
        assert(
          typeof n.bundle === "string" &&
            /^group\d*$/.test(n.bundle) &&
            typeof n.bundleName === "string"
        );
      ids.add(n.id);
      const d = signature(n, types[n.t]).params;
      assert(
        Object.keys(n.p).length === Object.keys(d).length &&
          Object.keys(d).every((k) => range(n.p[k], 0, 1))
      );
      assert([33, 129, 513].includes(n.curve.length) && n.curve.every((x: any) => range(x, -1, 1)));
    }
    assert(
      v.wires.every(
        (e: any) => e.length === 2 && e.every((x: any) => typeof x === "string" && x.includes("."))
      )
    );
    assert(
      v.mods.every(
        (m: Mapping) =>
          typeof m.src === "string" &&
          typeof m.dest === "string" &&
          m.src.includes(".") &&
          m.dest.includes(".") &&
          range(m.depth, -1, 1) &&
          [1, 2, 0.5, 3].includes(m.curve)
      )
    );
    validate({ ...v, lanes: [[], []] });
  }
  graph(doc);
  assert(typeof doc.name === "string" && range(doc.bpm, 35, 250) && range(doc.volume, 0, 1));
  upgrade(doc);
  assert(doc.notes.length === 2);
  const validNoteField = (k: string, v: unknown): boolean => {
    if (k === "slides") return validSlide(v);
    if (k === "vibrato") return validVibrato(v);
    if (k === "trill") return validTrill(v);
    if (k === "dynamics") return validDynamics(v);
    if (["slur", "tie", "accent", "staccato"].includes(k)) return typeof v === "boolean";
    if (["id", "to", "dynamic"].includes(k))
      return typeof v === "string" && /^[a-z0-9–-]{1,40}$/i.test(v);
    return (
      [
        "voice",
        "bend",
        "timbre",
        "pressure",
        "timbreEnd",
        "pressureEnd",
        "gate",
        "strength",
        "strum",
      ].includes(k) && range(v, -1, 4)
    );
  };
  function checkNotes(ns: any) {
    assert(
      ns.every(
        ([x, y, l, v]: any) =>
          range(x, 0, 4096) && range(y, 0, 127) && range(l, 0.00001, 4096) && range(v, 0, 1)
      )
    );
    for (const note of ns) {
      if (note[4])
        assert(
          typeof note[4] === "object" &&
            Object.entries<unknown>(note[4]).every(([k, v]) => validNoteField(k, v))
        );
    }
  }
  doc.notes.forEach(checkNotes);
  checkPatterns(doc, checkNotes);
  assert(Array.isArray(doc.lanes) && doc.lanes.length === 2 && doc.lanes.every(Array.isArray));
  for (const l of doc.lanes.flat()) {
    assert(
      typeof l.dest === "string" &&
        l.dest.includes(".") &&
        ["Smooth", "Linear", "Step"].includes(l.shape)
    );
    assert(checkMotion(l.motion));
    assert(
      l.points[0][0] === 0 &&
        l.points.at(-1)![0] === 1 &&
        l.points.every(
          ([x, y, c = 1]: any, i: number) =>
            range(c, 0.1, 8) && range(y, 0, 1) && range(x, 0, 1) && (!i || l.points[i - 1][0] < x)
        )
    );
  }
  for (const sub of doc.groups) {
    assert(typeof sub.name === "string");
    graph(sub);
  }
}

const PITCH_KEYS = new Set([
  "Tune",
  "Fine",
  "Tune1",
  "Fine1",
  "Tune2",
  "Fine2",
  "Tune3",
  "Fine3",
  "Octave",
  "Root",
  "Transpose",
]);
/** Controls that random variation leaves alone until someone unlocks them. */
export function defaultLocks(n: ModuleNode): string[] {
  const mixer = ["out", "summer", "strips"].includes(n.t);
  return Object.keys(n.p)
    .filter((key) => mixer || PITCH_KEYS.has(key))
    .map((key) => n.id + "." + key);
}
export function lockDefaults(track: any, n: ModuleNode) {
  track.locks = [...new Set([...track.locks, ...defaultLocks(n)])];
}
export function initLocks(track: any) {
  if (track.lockInit) return;
  track.nodes.forEach((n: any) => lockDefaults(track, n));
  track.lockInit = true;
}
// Extend older patches without silently filling unrelated missing fields.
const TONE_EXTRA_KEYS: Record<string, string[]> = {
  sampler: ["Tracking", "Dynamics", "Drive", "Roll", "Blend", "Crossfade", "Damper"],
  kick: ["Roll"],
  snare: ["Roll"],
  metal: ["Roll"],
  crash: ["Roll"],
  filter: ["Mode", "Bias", "Drive"],
  fold: ["Asym", "Disperse", "Freq", "Tilt", "Feedback", "Skew"],
  stutter: ["Time", "Span", "Disorder", "Reverse", "Seed"],
  mix: ["D", "E", "F", "G", "H"],
  delay: ["TimeR", "Division", "DivisionR", "Cross", "PingPong", "Tone", "Type", "Age"],
};
function toneDefaults(n: ModuleNode) {
  const extra = TONE_EXTRA_KEYS[n.t];
  if (!extra) return;
  const defaults = make(n.t).p;
  for (const k of extra) if (!Object.hasOwn(n.p, k)) n.p[k] = defaults[k];
}
import { validateSequence } from "../sequencing/sequencing";
import { validAnalogConfig } from "../modules/analog";
import { validDelayConfig } from "../modules/delayLayout";
import {
  isBusLikeType,
  syncBusParams,
  validBusLanes,
  validNotesNode,
} from "../modules/patchUtilities";
function checkModule(n: ModuleNode) {
  toneDefaults(n);
  const assert = (v: any) => {
    if (!v) throw Error("Invalid " + n.t + " configuration");
  };
  if (n.rackSlot !== undefined)
    assert(Number.isInteger(n.rackSlot) && n.rackSlot >= 0 && n.rackSlot <= 128);
  if (n.desc !== undefined) assert(typeof n.desc === "string" && n.desc.length <= 40);
  if (n.comp !== undefined) assert(typeof n.comp === "string" && n.comp.length > 0);
  if (n.bypass !== undefined) assert(canBypass(n.t) && typeof n.bypass === "boolean");
  if (n.analog !== undefined) assert(validAnalogConfig(n.analog, n.t));
  for (const [k, v] of Object.entries<any>(initial(n.t))) n[k] ??= v;
  if (n.t === "notes") assert(validNotesNode(n));
  if (isBusLikeType(n.t)) {
    assert(validBusLanes(n.lanes));
    syncBusParams(n);
  }
  validateSequence(n);
  if (n.t === "additive")
    assert(
      Array.isArray(n.spectrum) &&
        n.spectrum.length === 64 &&
        n.spectrum.every((x: number) => Number.isFinite(x) && x >= 0 && x <= 1)
    );
  if (n.t === "sampler") pcm(n.sample);
  if (n.t === "complex") {
    const wave = (w: any) => ["Sine", "Triangle", "Saw", "Square"].includes(w ?? "Sine");
    assert(
      wave(n.carrier) &&
        wave(n.modWave) &&
        ["Through-zero", "Phase", "Exponential"].includes(n.topology ?? "Phase")
    );
    for (const [v, max] of [
      [n.back, 3],
      [n.tune, 24],
      [n.modTune, 24],
    ])
      assert(Number.isFinite(v ?? 0) && Math.abs(v ?? 0) <= max);
  }
  if (n.t === "env") assert([0.5, 1, 2, 4].includes(n.contour ?? 1));
  if (n.t === "mycelium") {
    const valid = (x: number) => Number.isInteger(x) && x >= 0 && x < 32;
    assert(
      valid(n.east ?? 10) &&
        valid(n.west ?? 21) &&
        Number.isFinite(n.evolve ?? 0) &&
        Math.abs(n.evolve ?? 0) <= 1 &&
        Object.values<any>(n.tuning || {}).every((x) => Number.isFinite(x) && Math.abs(x) <= 24)
    );
    assert(
      valid(n.pickup) &&
        Array.isArray(n.edges) &&
        n.edges.length <= 496 &&
        n.edges.every(
          (e) =>
            Array.isArray(e) &&
            e.length >= 2 &&
            e.length <= 3 &&
            e.slice(0, 2).every(valid) &&
            (e.length === 2 || (Number.isFinite(e[2]) && Math.abs(e[2]) <= 3)) &&
            e[0] !== e[1]
        )
    );
  }
  if (n.t === "mseg") {
    assert(Number.isInteger(n.division ?? 2) && (n.division ?? 2) >= 0 && (n.division ?? 2) < 12);
    assert(
      Array.isArray(n.points) &&
        n.points.length >= 3 &&
        n.points.length <= 64 &&
        n.points.every(
          ([x, y, c = 1], i: number) =>
            [x, y, c].every(Number.isFinite) &&
            x >= 0 &&
            x <= 1 &&
            y >= 0 &&
            y <= 1 &&
            c > 0 &&
            c <= 5 &&
            (!i || x > n.points[i - 1][0])
        )
    );
    assert(
      n.points[0][0] === 0 &&
        n.points.at(-1)![0] === 1 &&
        Number.isInteger(n.loop) &&
        Number.isInteger(n.sustain) &&
        n.loop >= 0 &&
        n.loop < n.sustain &&
        n.sustain < n.points.length - 1 &&
        ["Sustain", "One shot", "Loop"].includes(n.behavior)
    );
  }
  if (n.t === "delay") assert(validDelayConfig(n));
  if (n.t === "stutter") assert(typeof (n.sync ?? true) === "boolean");
  if (n.t === "glitch")
    assert(
      typeof (n.sync ?? true) === "boolean" &&
        Number.isInteger(n.division ?? 7) &&
        (n.division ?? 7) >= 0 &&
        (n.division ?? 7) < 12
    );
  if (n.t === "macro")
    assert(
      Array.isArray(n.names) &&
        n.names.length === 4 &&
        n.names.every((k) => typeof k === "string" && k.length <= 16)
    );
  if (n.t === "lfo")
    assert(
      Number.isInteger(n.division) &&
        n.division >= 0 &&
        n.division < 12 &&
        [n.bend, n.phase].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) &&
        ["Draw", "Sine", "Triangle", "Pulse", "Bend"].includes(n.mode)
    );
}
function checkTrackKey(key: unknown) {
  if (key === undefined) return;
  if (!key || typeof key !== "object" || Array.isArray(key)) throw Error("Invalid key");
  if (Object.keys(key).some((k) => k !== "root" && k !== "scale")) throw Error("Invalid key");
  const { root, scale } = key as { root?: unknown; scale?: unknown };
  if (typeof root !== "number" || typeof scale !== "string") throw Error("Invalid key");
  normalizeKeySpec({ root, scale });
}

export function checkProject(v: any) {
  project(v);
  const ids = new Set();
  const check = (x: any, min: number, max: number) => {
    if (!Number.isFinite(x) || x < min || x > max) throw Error("Setting outside supported range");
  };
  const chain = (nodes: any) => {
    if (!Array.isArray(nodes) || nodes.length > 12) throw Error("Invalid insert chain");
    for (const n of nodes) {
      if (n.uid != null && (typeof n.uid !== "string" || !/^[0-9a-f]{8}$/.test(n.uid)))
        throw Error("Invalid effect identity");
      toneDefaults(n);
      if (
        !effects.includes(n.t) ||
        Object.keys(n.p).length !== Object.keys(types[n.t].params).length
      )
        throw Error("Invalid insert");
      for (const key in types[n.t].params) check(n.p[key], 0, 1);
    }
  };
  chain(v.fx ?? []);
  chain(v.masterFX ?? []);
  checkSwing(v.swing);
  function checkRow(d: any) {
    chain(d.insert ?? []);
    if (["solo", "muted"].some((k) => d[k] != null && typeof d[k] !== "boolean"))
      throw Error("Invalid drum switch");
    check(d.bars ?? 1, 1, 16);
    check(d.level ?? 1, 0, 1);
    check(d.send ?? 0, 0, 1);
    check(d.pitch ?? 36, 0, 127);
    check(d.human ?? 0, 0, 100);
    if (
      !Number.isInteger(d.bars ?? 1) ||
      !Number.isInteger(d.pitch ?? 36) ||
      !Number.isInteger(d.human ?? 0) ||
      new Set(d.hits).size !== d.hits.length
    )
      throw Error("Invalid drum cycle");
    for (const [tick, h] of Object.entries<any>(d.steps || {})) {
      if (!/^(0|[1-9][0-9]*)$/.test(tick) || +tick >= 12288 || !h || typeof h !== "object")
        throw Error("Invalid drum hit");
      check(h.vel ?? 1, 0, 1);
      check(h.repeat ?? 1, 1, 8);
      check(h.chance ?? 100, 0, 100);
      check(h.shift ?? 0, -240, 240);
      check(h.pitch ?? 36, 0, 127);
      check(h.sound ?? 0, 0, 7);
      check(h.flam ?? 0, 0, 3);
      if (![h.repeat ?? 1, h.pitch ?? 36, h.sound ?? 0, h.flam ?? 0].every(Number.isInteger))
        throw Error("Invalid pad step");
      if (h.roll != null && !rollShapes.includes(h.roll)) throw Error("Invalid pad step");
      if (h.every != null && !parseEvery(h.every)) throw Error("Invalid pad step");
    }
  }
  v.drums.forEach(checkRow);
  checkDrumPatterns(v, checkRow);
  verify(v);
  for (const tr of [v, ...v.layers]) {
    if (
      !/^(main|track[2-4])$/.test(tr.track) ||
      ids.has(tr.track) ||
      typeof tr.label !== "string" ||
      !Array.isArray(tr.locks)
    )
      throw Error("Invalid instrument");
    ids.add(tr.track);
    if (
      (tr.modPort != null && typeof tr.modPort !== "string") ||
      (tr.effectTarget != null && typeof tr.effectTarget !== "string") ||
      (tr.effect != null && typeof tr.effect !== "boolean")
    )
      throw Error("Invalid bus routing");
    chain(tr.insert ?? []);
    check(tr.pan ?? 0, -1, 1);
    check(tr.sendB ?? 0, 0, 1);
    check(tr.duck ?? 0, 0, 1);
    checkTrackKey(tr.key);
    const c = { ...genDefaults, ...tr.gen };
    if (
      !Object.hasOwn(grids, c.step) ||
      !Object.hasOwn(scaleOptions, c.scale) ||
      typeof c.progression !== "string" ||
      !Number.isInteger(c.motif) ||
      !Number.isInteger(c.voices)
    )
      throw Error("Invalid phrase");
    for (const [k, max] of Object.entries<any>({
      root: 11,
      oct: 96,
      seed: 999999,
      motif: 32,
      voices: 4,
      invert: 3,
      density: 100,
      variation: 100,
      length: 100,
      human: 100,
    }))
      check(c[k], ["motif", "voices"].includes(k) ? 1 : 0, max);
    if (
      tr.chord &&
      (!Array.isArray(tr.chord) ||
        tr.chord.length > 8 ||
        !tr.chord.every((x: any) => Number.isInteger(x) && Math.abs(x) <= 48))
    )
      throw Error("Invalid harmony");
    if (tr.generators && (!Array.isArray(tr.generators) || tr.generators.length > 8))
      throw Error("Invalid generators");
    if (
      tr.variations &&
      (!Array.isArray(tr.variations) ||
        tr.variations.length > 12 ||
        tr.variations.some((v: any) =>
          Object.values<any>(v).some((params) =>
            Object.values<any>(params).some((x) => !Number.isFinite(x) || x < 0 || x > 1)
          )
        ))
    )
      throw Error("Invalid variation");
    if (tr.limits)
      for (const range of Object.values<any>(tr.limits)) {
        if (!Array.isArray(range) || range.length !== 2 || range[0] > range[1])
          throw Error("Invalid modulation range");
        range.forEach((v) => check(v, 0, 100));
      }
    const q = tr.settings;
    if (["legato", "sleep"].some((k) => q[k] != null && typeof q[k] !== "boolean"))
      throw Error("Use true or false for legato and sleep");
    if (
      ![1, 2, 3, 4, 6, 8].includes(q.voices) ||
      ![1, 2, 3, 4].includes(q.unison) ||
      !["Oldest", "Lowest", "Quietest"].includes(q.steal)
    )
      throw Error("Unknown allocation mode");
    check(q.width, 0, 1);
    check(q.phase, 0, 1);
    check(q.detune, 0, 60);
    check(q.glide, 0, 500);
    check(tr.level, 0, 1);
    check(tr.send, 0, 1);
    tr.bars = v.bars;
    for (const graph of [tr, ...tr.groups]) for (const n of graph.nodes) n.scope ??= "voice";
    migrateRoutes(tr);
    checkPatch({
      ...tr,
      name: tr.name ?? v.name,
      volume: v.volume,
      bpm: v.bpm,
      meter: v.meter,
      drums: v.drums,
    });
    for (const loop of tr.loops || [])
      checkPatch({
        ...tr,
        patterns: undefined,
        name: v.name,
        volume: v.volume,
        bpm: v.bpm,
        meter: v.meter,
        drums: v.drums,
        notes: [[], loop.notes],
        lanes: [[], loop.lanes],
      });
    validate(tr);
    initLocks(tr);
  }
}
