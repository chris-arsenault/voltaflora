import type { Session, ModuleNode, Mapping, DrumRow } from "./model";
import { attachLane, signalBank, publishHit, publishLead, heldPrefix } from "./laneSignals";
import type { StereoPair } from "../modules/summer";
import { groove } from "../sequencing/groove";
import { rowSpan, drumNumber } from "../sequencing/drumPatterns";
import { signature, laneKey, updateLanes } from "../audio/updates";
import { polyPort } from "./voices";
import { Events } from "./events";
import { gateLength } from "./expression";
import { stereo } from "./returns";
import { q, combineTies, duration, drumEvents } from "../sequencing/music";
import { Engine } from "./engine";
import { compile } from "./plan";
import { resolve } from "./voices";
import { types, make, ports, order, validate } from "../modules/modules";
import { count, upgrade, seconds, drumSample } from "../sequencing/rhythm";
import {
  canSkipPadTrack,
  computeQuietFrames,
  invalidateRestCheck,
  isVoiceIdleNow,
  recordRestCheck,
  resolveSleepMode,
  stepSleepingPadTrack,
} from "./padSleep";

export const defaults: Record<string, any> = {
  voices: 4,
  unison: 1,
  detune: 10,
  width: 0.68,
  phase: 0.25,
  glide: 0,
  legato: false,
  steal: "Oldest",
};
export function prepareTrack(g: Session) {
  g.bars ??= 1;
  if (
    !Number.isInteger(g.bars) ||
    g.bars < 1 ||
    g.bars > 16 ||
    !Number.isInteger(g.repeats ?? 1) ||
    (g.repeats ?? 1) < 1 ||
    (g.repeats ?? 1) > 16 ||
    !Number.isInteger(g.offset ?? 0) ||
    (g.offset ?? 0) < 0 ||
    (g.offset ?? 0) > 64
  )
    throw Error("Invalid clip length");
  g.settings ??= { ...defaults, voices: 1 };
  g.track ??= "main";
  g.label ??= "Instrument 1";
  g.level ??= 1;
  g.send ??= 0;
  g.locks ??= [];
  return g;
}
export function project(g: Session) {
  upgrade(g);
  prepareTrack(g);
  g.layers ??= [];
  for (const t of g.layers) prepareTrack(t);
  return g;
}
export function preset(kind = "mycelium"): Session {
  if (kind === "confluence") {
    const g = preset("complex");
    g.name = "Confluence";
    g.settings.voices = 3;
    g.nodes = [
      "complex",
      "mseg",
      "filter",
      "vca",
      "voicesum",
      "lfo",
      "voicereduce",
      "fold",
      "delay",
      "out",
    ].map((t) => make(t));
    g.nodes[0].local = { count: 3, cents: 9 };
    g.nodes[5].sync = true;
    g.nodes[5].division = 2;
    g.nodes[6].method = 1;
    g.wires = [
      ["note.Pitch", "complex.Pitch"],
      ["note.Gate", "mseg.Gate"],
      ["complex.Out", "filter.In"],
      ["filter.Out", "vca.In"],
      ["mseg.Env", "vca.CV"],
      ["vca.Out", "voicesum.In"],
      ["note.Velocity", "voicereduce.In"],
      ["voicesum.Out", "fold.In"],
      ["fold.Out", "delay.In"],
      ["delay.Out", "out.In"],
    ];
    g.mods = [
      { src: "lfo.Out", dest: "filter.Cutoff", depth: 0.14, curve: 1 },
      { src: "note.Pitch", dest: "filter.Cutoff", depth: 0.24, curve: 1, center: 43, span: 24 },
      { src: "voicereduce.Out", dest: "fold.Drive", depth: 0.28, curve: 1 },
    ];
    g.send = 0;
    return g;
  }
  if (kind === "prism") {
    const g = preset("complex");
    g.name = "Prism";
    g.wires = g.wires.filter(([s]) => s !== "note.Pitch");
    g.mods = g.mods.filter((m: Mapping) => m.src !== "note.Velocity" && m.dest !== "filter.Cutoff");
    g.mods.push({
      src: "note.Pitch",
      dest: "filter.Cutoff",
      center: 43,
      span: 18,
      depth: 0.56,
      curve: 1,
    });
    return g;
  }
  const g: any = {
    track: "main",
    label: kind === "complex" ? "Duplex" : "Mycelium",
    name: kind === "complex" ? "Glasshouse" : "Root Choir",
    bpm: 104,
    volume: 0.64,
    meter: [4, 4],
    drums: [0, 0, 0],
    clip: true,
    generator: {},
    groups: [],
    lanes: [[], []],
    nodes: [kind, "mseg", "filter", "lfo", "macro", "vca", "out"].map((k) => make(k)),
    wires: [
      ["note.Pitch", kind + ".Pitch"],
      ["note.Gate", "mseg.Gate"],
      [kind + ".Out", "filter.In"],
      ["filter.Out", "vca.In"],
      ["mseg.Env", "vca.CV"],
      ["vca.Out", "out.In"],
      ["mseg.Env", "filter.CV"],
    ],
    mods: [
      { src: "lfo.Out", dest: "filter.Cutoff", depth: 0.26, curve: 1, via: "macro.B" },
      {
        src: "macro.A",
        dest: kind + (kind === "complex" ? ".Index" : ".Couple"),
        depth: 0.62,
        curve: 1,
      },
      {
        src: "note.Velocity",
        dest: kind + (kind === "complex" ? ".Fold" : ".Focus"),
        depth: 0.48,
        curve: 1,
      },
      { src: "macro.C", dest: "filter.Res", depth: 0.23, curve: 1 },
      { src: "macro.D", dest: "mseg.Time", depth: 0.14, curve: 1 },
    ],
    settings: { ...defaults, voices: 4 },
    level: 0.86,
    send: 0.72,
    notes: [
      [
        [0, 36, 7, 0.68],
        [0, 43, 7, 0.53],
        [0, 51, 7, 0.79],
        [8, 34, 4, 0.82],
        [8, 41, 4, 0.6],
        [8, 50, 4, 0.62],
        [12, 39, 3, 0.7],
        [12, 46, 3, 0.62],
        [12, 55, 3, 0.92],
      ],
      [
        [0, 36, 7, 0.8],
        [0, 43, 7, 0.65],
        [8, 48, 3, 0.6],
        [12, 51, 3, 0.83],
      ],
    ],
  };
  g.nodes[3].sync = true;
  g.nodes[3].division = 2;
  g.nodes[4].names = ["Bind", "Sway", "Bite", "Decay"];
  return project(g);
}

// Assign a repeating phrase before entering the render loop. Adjacent slurs get
// priority over idle slots. Stolen notes are truncated only in the render plan.
export function allocate(notes: any, settings: any) {
  const slots: any[][] = Array.from({ length: settings.voices }, (): any[] => []);
  const ordered = combineTies(notes).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const last = (s: any) => s.at(-1),
    end = (s: any) => (s.length ? q(last(s)[0] + last(s)[2]) : -1);
  // Prefer a voice that has spent longest in release. Reserve outgoing
  // slurs until their targets arrive, even when a chord starts at that tick.
  const off = (s: any) => {
    const a = last(s);
    return a ? q(a[0] + gateLength(a[2], a[4], a[4]?.slur)) : -1;
  };
  for (const note of ordered) {
    const [t, p] = note;
    const close = (a: any, b: any) => Math.abs(last(a)[1] - p) - Math.abs(last(b)[1] - p);
    let slot: any[] | undefined = slots
      .filter(
        (s) => end(s) === t && last(s)[4]?.slur && (!last(s)[4].to || last(s)[4].to === note[4]?.id)
      )
      .sort(close)[0];
    if (!slot && settings.legato)
      slot = slots
        .filter((s) => end(s) === t && !last(s)[4]?.staccato && !last(s)[4]?.to)
        .sort(close)[0];
    if (!slot)
      slot = slots
        .filter((s) => off(s) < t || (off(s) === t && !last(s)?.[4]?.to))
        .sort((a, b) => off(a) - off(b))[0];
    if (slot && last(slot)?.[0] === t) slot.pop();
    if (slot && end(slot) > t) {
      const a = last(slot),
        release = off(slot);
      a[2] = q(t - a[0]);
      a[4] = { ...a[4], gate: (release - a[0]) / a[2] };
    }
    if (!slot) slot = slots.find((s) => end(s) <= t);
    if (!slot) {
      slot = slots
        .slice()
        .sort((a, b) =>
          settings.steal === "Quietest"
            ? last(a)[3] - last(b)[3]
            : settings.steal === "Lowest"
              ? last(a)[1] - last(b)[1]
              : last(a)[0] - last(b)[0]
        )[0];
      if (last(slot)[0] === t) slot.pop();
      else last(slot)[2] = t - last(slot)[0];
    }
    if (
      end(slot) === t &&
      settings.legato &&
      last(slot)[4]?.gate == null &&
      !last(slot)[4]?.staccato
    )
      last(slot)[4] = { ...last(slot)[4], slur: true };
    slot.push(note.slice());
  }
  return slots;
}

export function laneCount(track: any, mode: any) {
  return Math.max(track.settings.voices, track.chord?.length || 1) * track.settings.unison;
}

function buildTrack(track: any, g: Session, previous: any, sr: number, clock: any, isPad = false) {
  validate(track);
  const cfg = track.settings,
    stacks: any[] = [];
  const parts = track.notes.map((ns: any) =>
    track.nodes.some((n: ModuleNode) => n.t === "clip") ? allocate(ns, cfg) : []
  );
  const total = cfg.unison;
  const family: any = {
    stacks,
    poly: resolve(track),
    nodes: order(track),
    inputs: new Map(track.wires.map(([s, t]: any) => [t, s])),
    outputs: ports(track, "outputs"),
    size: 1,
    l: 0,
    r: 0,
    clock: previous?.family.clock ?? 0,
  };
  family.output = { l: 0, r: 0 };
  family.speaker = track.nodes.some((n: ModuleNode) => n.t === "summer" || n.t === "instout");
  family.global = { ...clock.bank };
  family.transport = clock;
  const sleepMode = resolveSleepMode(track, isPad);
  const sleep = (family.sleep = sleepMode.sleep);
  const capacity = laneCount(track, 0) / total;
  const events =
    previous?.events.pool.length === capacity ? previous.events : new Events(track, capacity, sr);
  events.schedule(track, count(g), (sr * 15) / g.bpm);
  for (let i = 0; i < capacity; i++) {
    const notes = parts.map((ss: any) => ss[i] || []);
    for (let u = 0; u < total; u++) {
      const position = total === 1 ? 0 : (2 * u) / (total - 1) - 1;
      const host =
        previous?.stacks.find((v: any) => v.slot === i && v.copy === u) ?? new Engine(sr);
      host.slot = i;
      host.copy = u;
      host.interval = track.chord?.[i] || 0;
      const seed = cfg.phase * (u / total),
        change = seed - (host.seed || 0);
      if (change)
        for (const n of track.nodes) {
          const s = host.states[n.id];
          if (!s || !family.poly.has(n.id) || !types[n.t].pitched) continue;
          if (s.phases)
            for (let k = 0; k < s.phases.length; k++) s.phases[k] = (s.phases[k] + change + 1) % 1;
          else s.a = (s.a + change + 1) % 1;
        }
      host.seed = seed;
      host.detune = (position * cfg.detune) / 100;
      host.left = Math.sqrt(1 - position * cfg.width);
      host.right = Math.sqrt(1 + position * cfg.width);
      host.delta = 1 / (sr * seconds(g));
      host.slide = 1 / Math.max(1, sr * 0.001 * cfg.glide);
      const doc = {
        ...track,
        generator: { ...track.generator, ...track.generators?.[i] },
        notes,
        meter: g.meter,
        bpm: g.bpm,
        drums: g.drums,
      };
      compile(host, doc, family);
      host.sampleStates = track.nodes
        .filter((n: ModuleNode) => n.t === "sampler")
        .map((n: ModuleNode) => host.states[n.id])
        .filter(Boolean);
      stacks.push(host);
    }
  }
  // Node-major execution ensures that every voice has written a signal
  // before a reduction runs, even if it broadcasts into a later poly stage.
  const ops = [];
  family.size = stacks.length;
  const commits = [];
  const tails = track.wires
    .filter(
      ([s, d]: any) =>
        polyPort(family.poly, s) &&
        !family.poly.has(d.split(".")[0]) &&
        ["audio", "stereo"].includes(family.outputs[s])
    )
    .map(([s]: any) => s);
  for (const h of stacks) {
    h.idleChecked = false;
    h.canSleep = false;
    h.tail = tails.map((k: any) => h.signals[k]);
    for (const commit of h.commits)
      commits.push(
        sleep && commit.poly
          ? () => {
              if (!h.idle) commit();
            }
          : commit
      );
  }
  family.nodes.forEach((n: ModuleNode, i: any) => {
    const instances = family.poly.has(n.id) ? stacks.length : 1;
    for (let k = 0; k < instances; k++) {
      const h = stacks[k],
        tick = h.ops[i];
      // Suspension is opt-in. A free-running modular voice can be a drone.
      ops.push(
        sleep && family.poly.has(n.id)
          ? () => {
              if (!h.idle) tick();
            }
          : tick
      );
    }
  });
  ops.push(...commits);
  return {
    track,
    bound: { nodes: track.nodes, mods: track.mods, lanes: track.lanes },
    laneKey: laneKey(track),
    stacks,
    events,
    family,
    program: ops,
    peak: previous?.peak || 0,
    prev: previous?.prev || 0,
    isPad,
    verifyAtRest: sleepMode.verifyAtRest,
    quietFrames: computeQuietFrames(track, family.poly, g.bpm, sr, false),
    sharedQuietFrames: computeQuietFrames(track, family.poly, g.bpm, sr, true),
    amp: 1 / Math.sqrt(stacks.length),
  };
}

function runVoice(
  h: any,
  m: any,
  edit: any,
  t: any,
  phase: number,
  dr: any,
  events: any,
  sleep: any,
  verifyAtRest = false
) {
  h.mode = m;
  h.phase = phase;
  h.edit = edit;
  h.dr = dr;
  if (!edit) h.performance.read(m, t);
  h.idle = isVoiceIdleNow(
    h,
    events.pool[h.slot].state,
    Boolean(sleep),
    Boolean(edit),
    verifyAtRest
  );
  if (h.idle && h.wasIdle && edit && !h.performance.pulse) {
    h.l = h.r = 0;
    return;
  }
  h.wasIdle = h.idle;
  events.publish(h);
  const b = h.performance.bus,
    goal = b.Pitch.v;
  if (h.currentPitch === undefined || !h.previousGate || h.attack) h.currentPitch = goal;
  else h.currentPitch += (goal - h.currentPitch) * h.slide;
  h.previousGate = b.Gate.v;
  b.Pitch.v = h.currentPitch;
  h.l = h.r = 0;
}

// One graph executes the instrument, parallel sends and terminal mixer.
import { focusInstrumentIndex, type Focus } from "../audio/protocol";
const fallbackPair: StereoPair = { l: 0, r: 0, stereo: false };
export class Ensemble extends Engine {
  parts: any[];
  scratchInstrument = 0;
  instPairs: StereoPair[] = [];
  instSilent: boolean[] = [];
  declare kit: any[];
  declare clock: {
    bank: ReturnType<typeof signalBank>;
    turn: number;
    loop: number;
    epoch: number;
    [key: string]: any;
  };
  declare bar: number;
  declare monitor: any;
  declare bus: any;

  constructor(sr: number) {
    super(sr);
    this.parts = [];
  }
  private syncLayerInputs(g: Session): void {
    if (g.layers.length > 3) throw Error("A project supports up to four instruments.");
    for (const layer of g.layers) {
      layer.bars = g.bars;
      layer.notes = [layer.notes?.[0] ?? [], g.notes[1] ?? []];
    }
  }
  set(g: Session) {
    project(g);
    this.g = g;
    this.groove = groove(g);
    this.length = count(g);
    this.delta = 1 / (this.sr * seconds(g));
    this.clock ??= { bank: signalBank(), turn: 0, loop: 0, epoch: 0 };
    this.syncLayerInputs(g);
    const build = (track: Session, prev: any, isPad = false) => {
      const key = signature(track);
      if (prev && key === prev.signature) {
        prev.track = track;
        prev.events.track = track;
        for (const n of track.nodes) {
          const old = prev.bound.nodes.find((a: any) => a.id === n.id);
          old.curve = n.curve;
          old.bypass = n.bypass;
          for (const k in n.p) for (const h of prev.stacks) h.setKnob(n.id, k, n.p[k]);
        }
        track.mods.forEach((m: Mapping, i) => (prev.bound.mods[i].depth = m.depth));
        updateLanes(prev, track);
        invalidateRestCheck(prev);
        if (prev.score !== JSON.stringify([track.notes, g.bpm, g.meter, track.bars, g.swing]))
          this.reschedule(prev);
        return prev;
      }
      return Object.assign(buildTrack(track, g, prev, this.sr, this.clock, isPad), {
        signature: key,
        score: JSON.stringify([track.notes, g.bpm, g.meter, track.bars, g.swing]),
      });
    };
    this.parts = [g, ...g.layers].map((track, idx) => build(track, this.parts[idx]));
    const local = (patch: any, prev: any, pads: any) => {
      const p = build(
        {
          ...patch,
          notes: [[], []],
          clip: true,
          drums: g.drums,
          bpm: g.bpm,
          bars: g.bars,
          meter: g.meter,
          swing: g.swing,
        },
        prev,
        pads.length > 0
      );
      p.pads = pads;
      return p;
    };
    this.bus = g.kit ? local(g.kit.bus, this.bus, []) : null;
    for (let i = g.drums.length; i < (this.kit?.length || 0); i++) {
      for (const cell of Object.values<any>(this.kit[i].signals)) cell.v = 0;
    }
    this.bar ??= 0;
    if (!this.mode && g.loop && (this.bar < g.loop[0] || this.bar >= g.loop[1])) {
      // The absolute transport may be several passes into the same bar.
      const sameBar = this.bar % g.bars === g.loop[0];
      this.bar = g.loop[0];
      if (!sameBar) {
        this.pos[0] = 0;
        for (const part of this.parts) part.events.restart = true;
        for (const pad of this.kit || []) {
          pad.prev = Infinity;
          pad.age = 9;
        }
      }
    }
    const solo = g.drums.some((r) => r.solo);
    this.kit = g.drums.map((row: DrumRow, i: number) => {
      const old = this.kit?.[i];
      const patterns = g.drumPatterns
        ? Object.entries<any>(g.drumPatterns.bank).map(([n, lanes]) => [n, lanes[i]])
        : [[1, { hits: row.hits, steps: row.steps }]];
      const key = JSON.stringify([
        row.division,
        row.span,
        row.bars,
        row.pitch,
        row.sound,
        this.length,
        patterns,
      ]);
      const d = old ?? { event: { source: "pad", id: i * 1e9 }, age: 9, vol: 0 };
      d.event.duration = Math.round((0.45 * this.sr * 15) / g.bpm);
      if (key !== d.key) {
        d.bank = { 0: [] };
        for (const [n, seq] of patterns)
          d.bank[n] = drumEvents(
            { ...row, hits: seq.hits, steps: seq.steps },
            g,
            row.bars || 1,
            true
          );
        d.number = -1;
        d.next = 0;
        d.prev = Infinity;
        d.key = key;
      }
      d.row = row;
      d.silent = row.muted || (solo && !row.solo);
      d.span = rowSpan(row, this.length);
      d.fx = stereo(row.insert, this.sr, d.fx);
      const pad = g.kit?.pads[i];
      d.signals = attachLane(this.clock.bank, i);
      d.part = pad ? local(pad.patch, d.part, [d]) : null;
      if (pad) {
        d.event.duration = Math.max(1, Math.round((pad.gate * this.sr) / 1000));
        d.choke = pad.choke;
        d.left = pad.level * Math.sqrt(1 - pad.pan);
        d.right = pad.level * Math.sqrt(1 + pad.pan);
      }
      return d;
    });
    for (const p of this.parts)
      p.pads = this.kit.filter((d) => !d.part && d.row.target === p.track.track);
    this.monitor = this.parts[0].stacks[0];
  }
  reschedule(p: any) {
    const t = p.track,
      g = this.g;
    p.score = JSON.stringify([t.notes, g.bpm, g.meter, t.bars, g.swing]);
    p.events.schedule(t, this.length, (this.sr * 15) / g.bpm);
    const parts = t.nodes.some((n: ModuleNode) => n.t === "clip")
      ? t.notes.map((ns: any) => allocate(ns, t.settings))
      : null;
    for (const h of p.stacks) {
      h.delta = this.delta;
      h.g.bpm = g.bpm;
      h.g.meter = g.meter;
      h.g.bars = t.bars;
      if (parts)
        h.performance.replace(
          parts.map((ss: any) => ss[h.slot] || []),
          h.g
        );
    }
  }
  partForFocus(focus: Focus = null) {
    const instIdx = focusInstrumentIndex(focus);
    if (instIdx !== null) return this.parts[instIdx];
    if (focus === "sum") return this.bus;
    return typeof focus === "number" ? this.kit?.[focus]?.part : undefined;
  }
  setKnob(id: string, k: string, v: number, focus: Focus = null) {
    const part = this.partForFocus(focus);
    const n = part?.track.nodes.find((n: ModuleNode) => n.id === id);
    if (!n) return;
    n.p[k] = v;
    for (const voice of part.stacks) voice.setKnob(id, k, v);
    invalidateRestCheck(part);
  }
  disturb(id: string, i: number, focus: Focus = null) {
    const part = this.partForFocus(focus);
    for (const voice of part?.stacks || []) {
      const ph = voice.networks[id]?.phases;
      if (ph) ph[i] = (ph[i] + 0.43) % 1;
    }
  }
  processTrack(part: any, phase: number, local: any, inputL: any, inputR: any, wall = local) {
    const tr = part.track,
      m = this.mode,
      edit = m || tr.clip;
    let a = 0,
      b = 0;
    const family = part.family,
      size = family.size,
      ops = part.program;
    family.l = family.r = 0;
    family.clock++;
    const events = part.events;
    events.begin(m, Math.floor(wall / this.delta + 1e-5), part);
    if (!m)
      for (let z = 0; z < part.pads.length; z++) {
        const d = part.pads[z];
        if (d.fired && !d.silent) events.on(d.event);
      }
    for (let k = 0; k < size; k++) {
      const v = part.stacks[k];
      v.familyClock = family.clock;
      v.clipPhase = m ? phase : local / tr.bars;
      v.kitL = inputL;
      v.kitR = inputR;
      runVoice(
        v,
        m,
        edit,
        local * this.length,
        phase,
        this.dr,
        events,
        family.sleep,
        Boolean(part.verifyAtRest)
      );
      if (part === this.parts[0] && v.copy === 0 && (k === 0 || v.performance.bus.Gate.v))
        this.monitor = v;
    }
    for (let k = 0; k < ops.length; k++) ops[k]();
    for (let k = 0; k < size; k++) {
      const v = part.stacks[k];
      a += v.l * v.left;
      b += v.r * v.right;
    }
    part.tap?.sample();
    part.visuals?.sample();
    events.finish(part);
    const amp = part.amp;
    part.a = family.speaker ? family.output.l : family.l + a * amp;
    part.b = family.speaker ? family.output.r : family.r + b * amp;
    part.peak = Math.max(Math.abs(part.a), Math.abs(part.b), part.peak * 0.9999);
    recordRestCheck(part);
  }
  private computeSequenceSilence(count: number): void {
    const anySolo = this.parts.some((p) => Boolean(p.track.solo));
    for (let idx = 0; idx < count; idx++) {
      const tr = this.parts[idx].track;
      this.instSilent[idx] = Boolean(tr.muted) || (anySolo && !tr.solo);
    }
  }
  private prepareBlockSilence(): number {
    const count = this.parts.length;
    this.instSilent.length = count;
    const target = Math.max(0, Math.min(this.scratchInstrument, count - 1));
    if (this.mode) {
      for (let idx = 0; idx < count; idx++) this.instSilent[idx] = idx !== target;
    } else {
      this.computeSequenceSilence(count);
    }
    const consoleHost = this.parts[0]?.stacks?.[0];
    if (consoleHost) {
      consoleHost.inst = this.instPairs;
      consoleHost.instSilent = this.instSilent;
    }
    return target;
  }
  private renderMelodicSample(
    phase: number,
    bar: number,
    wall: number,
    kitL: number,
    kitR: number,
    scratchTarget: number
  ) {
    const m = this.mode;
    if (m) {
      if (scratchTarget > 0) {
        const focused = this.parts[scratchTarget];
        this.processTrack(focused, phase, phase, 0, 0, wall);
        this.instPairs[scratchTarget] = focused.family.pair ?? fallbackPair;
      }
      const root = this.parts[0];
      this.processTrack(root, phase, phase, 0, 0, wall);
      publishLead(this.clock.bank, this.parts[scratchTarget], heldPrefix(scratchTarget), false);
      return root;
    }
    for (let idx = 1; idx < this.parts.length; idx++) {
      const extra = this.parts[idx];
      this.processTrack(extra, phase, bar + phase, 0, 0, bar + wall);
      this.instPairs[idx] = extra.family.pair ?? fallbackPair;
      publishLead(this.clock.bank, extra, heldPrefix(idx), this.instSilent[idx]);
    }
    for (let idx = this.parts.length; idx < 4; idx++) {
      const prefix = heldPrefix(idx);
      this.clock.bank[prefix + ".Gate"].v = 0;
      this.clock.bank[prefix + ".Trigger"].v = 0;
    }
    const part = this.parts[0];
    this.processTrack(part, phase, bar + phase, kitL, kitR, bar + wall);
    if (!part.family.speaker) {
      if (this.instSilent[0]) {
        part.a = kitL;
        part.b = kitR;
      } else {
        part.a += kitL;
        part.b += kitR;
      }
    }
    publishLead(this.clock.bank, part, "mainHeld", this.instSilent[0]);
    return part;
  }
  render(L: Float32Array, R: Float32Array) {
    if (!this.g) return;
    const g = this.g,
      m = this.mode,
      sr = this.sr,
      scratchTarget = this.prepareBlockSilence();
    for (let i = 0; i < L.length; i++) {
      this.level += 0.005 * ((this.running ? g.volume : 0) - this.level);
      if (!this.running && this.level < 0.0001) {
        L[i] = R[i] = 0;
        continue;
      }
      const wall = this.pos[m],
        t = this.groove ? this.groove.position(wall * this.length) : wall * this.length;
      const phase = this.groove ? t / this.length : wall,
        bar = this.bar % g.bars;
      const pattern = drumNumber(g, bar);
      const c = this.clock;
      c.time = c.turn * this.length + t;
      c.straight = (c.turn + wall) * this.length;
      c.bar = this.length;
      c.beat = 16 / g.meter[1];
      c.phase = phase;
      c.running = this.running;
      c.unit = (this.sr * 15) / g.bpm;
      let l = 0,
        r = 0;
      if (!m)
        for (let j = 0; j < this.kit.length; j++) {
          const d = this.kit[j],
            row = d.row,
            time = (this.bar * this.length + t) % d.span;
          if (pattern !== d.number) {
            d.number = pattern;
            d.events = d.bank[pattern] || d.bank[0];
            d.prev = Infinity;
          }
          d.fired = false;
          if (time < d.prev) {
            d.next = 0;
            while (d.next < d.events.length && d.events[d.next].start < time - 0.001) d.next++;
          }
          d.prev = time;
          while (d.next < d.events.length && d.events[d.next].start <= time + 0.000001) {
            const hit = d.events[d.next++];
            if (hit.chance < 100) {
              const cycle = Math.floor(
                (this.bar * this.length + t) / (row.span || this.length * (row.bars || 1))
              );
              let seed =
                Math.imul(cycle + 1, 2654435761) ^
                Math.imul(hit.tick + 1, 2246822519) ^
                (row.seed ?? j);
              seed = Math.imul(seed ^ (seed >>> 16), 3266489917);
              if ((seed >>> 0) / 4294967296 >= hit.chance / 100) continue;
            }
            if (!d.silent) {
              d.strikes = (d.strikes || 0) + 1;
              d.lastStrike = this.parts[0].events.frame;
            }
            d.event.sample = hit.sample;
            d.hit = hit;
            d.age = 0;
            d.vol = hit.vel;
            d.sound = hit.sound;
            d.fired = true;
            d.event.pitch = hit.pitch;
            d.event.velocity = hit.vel;
            d.event.id++;
          }
          if (j < 3) this.dr[j] = d.silent ? 9 : d.age;
          publishHit(d, sr);
          if (d.part && d.fired && !d.silent) {
            d.choked = false;
            if (d.choke)
              for (const other of this.kit)
                if (other !== d && other.choke === d.choke) {
                  other.choked = true;
                  for (const voice of other.part.stacks)
                    for (const state of voice.sampleStates) state.playing = false;
                }
          }
          if (!d.part && !d.silent && !row.target && (d.age < 0.75 || row.insert?.length)) {
            const x = drumSample(d.sound ?? 7, d.age)! * d.vol * (row.level ?? 1);
            const a = d.fx[0](x),
              b = d.fx[1](x);
            l += a;
            r += b;
          }
          d.age += 1 / sr;
        }
      if (!m && this.bus) {
        const localWall = bar + wall;
        const localFrame = Math.floor(localWall / this.delta + 1e-5);
        for (let j = 0; j < this.kit.length; j++) {
          const d = this.kit[j];
          if (canSkipPadTrack(d.part, Boolean(d.fired && !d.silent))) {
            stepSleepingPadTrack(d.part, localFrame);
            continue;
          }
          this.processTrack(d.part, phase, bar + phase, 0, 0, localWall);
          if (!d.silent && !d.choked) {
            l += d.part.a * d.left;
            r += d.part.b * d.right;
          }
        }
        this.processTrack(this.bus, phase, bar + phase, l, r, localWall);
        l = this.bus.a;
        r = this.bus.b;
      }
      const part = this.renderMelodicSample(phase, bar, wall, l, r, scratchTarget);
      L[i] = Math.tanh(part.a) * this.level;
      R[i] = Math.tanh(part.b) * this.level;
      if (this.running) {
        this.pos[m] = (wall + this.delta) % 1;
        if (this.pos[m] < wall) {
          c.turn++;
          if (m) c.loop++;
          else {
            this.bar++;
            if (g.loop && this.bar >= g.loop[1]) this.bar = g.loop[0];
            if (g.loop ? this.bar === g.loop[0] : this.bar % g.bars === 0) c.loop++;
          }
        }
      }
    }
  }
}
