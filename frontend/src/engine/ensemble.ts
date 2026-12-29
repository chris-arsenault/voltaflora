import { focusInstrumentIndex, type Focus } from "../audio/protocol";
import { laneKey, updateLanes } from "../audio/updates";
import type { StereoPair } from "../modules/summer";
import { isAnalogFilter } from "../modules/analog";
import { order, ports, types } from "../modules/modules";
import { drumNumber } from "../sequencing/drumPatterns";
import { groove } from "../sequencing/groove";
import { resolveTrackSourceKey } from "../sequencing/keyMap";
import { combineTies, q } from "../sequencing/music";
import { count, seconds, upgrade } from "../sequencing/rhythm";
import { canSplitConsole, consoleTrack, mainInstrumentTrack } from "./consoleSplit";
import { bindStacksToRuntime, resolveInstoutStereo } from "./dsp/partSignals";
import { TransitionController, type TransportBoundary } from "./transitions";
import { type ManagedPart, PartDspController, type StepBlockTiming } from "./dsp/partStep";
import type { FrameHostInputs } from "./dsp/partWatch";
import { VoiceHost } from "./voiceHost";
import { Events } from "./events";
import { gateLength } from "./expression";
import {
  buildKitRows,
  captureGlobalPadFrame,
  fastForwardSleepingPad,
  hasActiveChokePads,
  hasPendingManualKitHit,
  type KitRowSlot,
  stepKitFrame,
  tryFastForwardHitFreeKitBlock,
  wouldChokePadFire,
} from "./kitSchedule";
import { heldPrefix, publishLead, signalBank } from "./laneSignals";
import type { Mapping, ModuleNode, Patch, Session } from "./model";
import { computeQuietFrames, invalidateRestCheck, resolveSleepMode } from "./padSleep";
import {
  compileSession,
  kitTrack,
  laneCount,
  type PartProgram,
  type SessionPrograms,
} from "./programs";
import { clamp } from "./values";
import { polyPort, resolve } from "./voices";

const MAX_BLOCK = 128;
const fallbackPair: StereoPair = { l: 0, r: 0, stereo: false };

function reuseOrCreateEvents(
  track: Session,
  previous: ManagedPart | null | undefined,
  capacity: number,
  sr: number
): Events {
  if (previous?.events.pool.length === capacity) return previous.events;
  const events = new Events(track, capacity, sr);
  if (previous) {
    events.transpose = previous.events.transpose;
    events.keyMap = previous.events.keyMap;
  }
  return events;
}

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
  ) {
    throw Error("Invalid clip length");
  }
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

export function allocate(notes: any, settings: any) {
  const slots: any[][] = Array.from({ length: settings.voices }, (): any[] => []);
  const ordered = combineTies(notes).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const last = (s: any) => s.at(-1);
  const end = (s: any) => (s.length ? q(last(s)[0] + last(s)[2]) : -1);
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
    if (!slot && settings.legato) {
      slot = slots
        .filter((s) => end(s) === t && !last(s)[4]?.staccato && !last(s)[4]?.to)
        .sort(close)[0];
    }
    if (!slot) {
      slot = slots
        .filter((s) => off(s) < t || (off(s) === t && !last(s)?.[4]?.to))
        .sort((a, b) => off(a) - off(b))[0];
    }
    if (slot && last(slot)?.[0] === t) slot.pop();
    if (slot && end(slot) > t) {
      const a = last(slot);
      const release = off(slot);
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
    ) {
      last(slot)[4] = { ...last(slot)[4], slur: true };
    }
    slot.push(note.slice());
  }
  return slots;
}

function buildTrack(
  track: any,
  g: Session,
  previous: ManagedPart | null | undefined,
  sr: number,
  clock: any,
  { tape }: PartProgram,
  isPad = false
): ManagedPart {
  const cfg = track.settings;
  const stacks: VoiceHost[] = [];
  const parts = track.notes.map((ns: any) =>
    track.nodes.some((n: ModuleNode) => n.t === "clip") ? allocate(ns, cfg) : []
  );
  const total = cfg.unison;
  const poly = resolve(track);
  const inputs = new Map<string, string>(track.wires.map(([s, t]: any) => [t, s]));
  const outputs = ports(track, "outputs");
  const sleepMode = resolveSleepMode(track, isPad);
  const family: ManagedPart["family"] = {
    stacks,
    poly,
    nodes: order(track),
    inputs,
    outputs,
    size: 1,
    l: 0,
    r: 0,
    output: { l: 0, r: 0 },
    speaker: track.nodes.some((n: ModuleNode) => n.t === "summer" || n.t === "instout"),
    global: { ...clock.bank },
    transport: clock,
    sleep: sleepMode.sleep,
    clock: previous?.family.clock ?? 0,
  };

  const capacity = laneCount(track) / total;
  const events = reuseOrCreateEvents(track, previous, capacity, sr);
  events.schedule(track, count(g), (sr * 15) / g.bpm);

  for (let i = 0; i < capacity; i++) {
    const notes = parts.map((ss: any) => ss[i] || []);
    for (let u = 0; u < total; u++) {
      const position = total === 1 ? 0 : (2 * u) / (total - 1) - 1;
      const host =
        (previous?.stacks.find((v: any) => v.slot === i && v.copy === u) as
          VoiceHost | undefined) ?? new VoiceHost(sr);
      host.slot = i;
      host.copy = u;
      host.interval = track.chord?.[i] || 0;
      const seed = cfg.phase * (u / total);
      const change = seed - (host.seed || 0);
      if (change) {
        for (const n of track.nodes) {
          const s = host.states[n.id];
          if (!s || !poly.has(n.id) || !types[n.t].pitched) continue;
          const ph = host.networks?.[n.id] as { phases?: Float64Array } | undefined;
          if (ph?.phases) {
            for (let k = 0; k < ph.phases.length; k++) {
              ph.phases[k] = (ph.phases[k] + change + 1) % 1;
            }
          } else if (typeof s.a === "number") {
            s.a = (s.a + change + 1) % 1;
          }
        }
      }
      host.seed = seed;
      host.detune = (position * cfg.detune) / 100;
      host.left = Math.sqrt(1 - position * cfg.width);
      host.right = Math.sqrt(1 + position * cfg.width);
      host.delta = 1 / (sr * seconds(g));
      host.slide = 1 / Math.max(1, sr * 0.001 * cfg.glide);
      host.g = {
        ...track,
        generator: { ...track.generator, ...track.generators?.[i] },
        notes,
        meter: g.meter,
        bpm: g.bpm,
        drums: g.drums,
      };
      stacks.push(host);
    }
  }

  family.size = stacks.length;
  const dsp = previous?.dsp ?? new PartDspController(sr);
  const trackWithTempo = { ...track, bpm: g.bpm, meter: g.meter, drums: g.drums };
  dsp.runtime.load(tape, trackWithTempo);
  bindStacksToRuntime({
    runtime: dsp.runtime,
    tape,
    track: trackWithTempo,
    stacks,
    outputs,
    poly,
    globalBank: family.global,
  });
  for (let lane = 0; lane < stacks.length; lane++) {
    stacks[lane].performance.replace(stacks[lane].g.notes, stacks[lane].g);
  }

  const tailKeys = track.wires
    .filter(
      ([s, d]: any) =>
        polyPort(poly, s) && !poly.has(d.split(".")[0]) && ["audio", "stereo"].includes(outputs[s])
    )
    .map(([s]: any) => s as string);
  for (const h of stacks) {
    h.idleChecked = false;
    h.canSleep = false;
    h.tail = tailKeys.map((k: string) => h.signals[k]);
  }
  const instoutStereo = resolveInstoutStereo(track, poly, outputs, inputs, total);
  dsp.configureAfterCompile(tape, tailKeys, instoutStereo, stacks.length);

  return {
    track,
    bound: { nodes: track.nodes, mods: track.mods, lanes: track.lanes },
    laneKey: laneKey(track),
    stacks,
    events,
    family,
    program: [],
    pads: [],
    a: 0,
    b: 0,
    peak: previous?.peak || 0,
    prev: previous?.prev || 0,
    isPad,
    verifyAtRest: sleepMode.verifyAtRest,
    quietFrames: computeQuietFrames(track, poly, g.bpm, sr, false),
    sharedQuietFrames: computeQuietFrames(track, poly, g.bpm, sr, true),
    amp: 1 / Math.sqrt(stacks.length),
    dsp,
  };
}

export function setPartKnob(part: ManagedPart, id: string, k: string, v: number): void {
  const n = part.track.nodes.find((x: ModuleNode) => x.id === id);
  if (!n) return;
  n.p[k] = v;
  const boundNode = part.bound.nodes.find((x: ModuleNode) => x.id === id);
  if (boundNode) boundNode.p[k] = v;
  part.dsp.runtime.setKnob(id, k, v);
  const dest = `${id}.${k}`;
  const isModulated = part.track.mods.some((m: Mapping) => m.dest === dest);
  if (!isModulated) {
    const clamped = clamp(v);
    for (const voice of part.stacks) voice.effective[dest] = clamped;
  }
  invalidateRestCheck(part as any);
}

export class Ensemble {
  sr: number;
  pos: number[];
  running = false;
  mode = 0;
  level = 0;
  dr = [9, 9, 9];
  delta = 0;
  length = 16;
  declare g: Session;
  programs: SessionPrograms = {};
  declare groove: ReturnType<typeof groove>;
  parts: any[];
  console: ManagedPart | null = null;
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
  readonly transitions: TransitionController;

  private readonly transport10 = new Float64Array(MAX_BLOCK * 10);
  private readonly phaseBuf = new Float64Array(MAX_BLOCK);
  private readonly wallBuf = new Float64Array(MAX_BLOCK);
  private readonly localMelodicBuf = new Float64Array(MAX_BLOCK);
  private readonly localWallBuf = new Float64Array(MAX_BLOCK);
  private readonly levelBuf = new Float64Array(MAX_BLOCK);
  private readonly drBuf = new Float64Array(MAX_BLOCK * 3);
  private readonly kitLBuf = new Float64Array(MAX_BLOCK);
  private readonly kitRBuf = new Float64Array(MAX_BLOCK);
  private readonly allFiredBits = new Uint32Array(MAX_BLOCK);
  private readonly partPadMask = new Uint32Array(MAX_BLOCK);
  private readonly instPairBufs: Array<Float64Array | null> = [
    new Float64Array(MAX_BLOCK * 2),
    new Float64Array(MAX_BLOCK * 2),
    new Float64Array(MAX_BLOCK * 2),
    new Float64Array(MAX_BLOCK * 2),
  ];
  private readonly legacyInstPairBufs: Array<Float64Array | null> = [
    null,
    this.instPairBufs[1],
    this.instPairBufs[2],
    this.instPairBufs[3],
  ];
  private readonly instStereoFlags = [false, false, false, false];
  private readonly globalSnapshots = new Map<string, Float64Array>();
  private readonly kitStepScratch = { legacyL: 0, legacyR: 0, firedBits: 0 };
  private cachedSnapshotKeys: Array<{ padKeys: string[]; preMainReadsMainHeld: boolean } | null> = [
    null,
    null,
  ];
  private pendingBoundary: TransportBoundary | null = null;

  constructor(sr: number) {
    this.sr = sr;
    this.pos = [0, 0];
    this.g = undefined as unknown as Session;
    this.groove = undefined as unknown as ReturnType<typeof groove>;
    this.parts = [];
    this.transitions = new TransitionController(sr);
  }

  private syncLayerInputs(g: Session): void {
    if (g.layers.length > 3) throw Error("A project supports up to four instruments.");
    for (const layer of g.layers) {
      layer.bars = g.bars;
      layer.notes = [layer.notes?.[0] ?? [], g.notes[1] ?? []];
    }
  }

  private updateExistingPart(prev: ManagedPart, track: Session, g: Session): ManagedPart {
    prev.track = track;
    prev.events.track = track;
    prev.events.sourceKey = resolveTrackSourceKey(track);
    for (const n of track.nodes) {
      const old = prev.bound.nodes.find((a: any) => a.id === n.id);
      if (!old) continue;
      if (old.curve !== n.curve) {
        old.curve = n.curve;
        if (Array.isArray(n.curve)) prev.dsp.runtime.updateLiveTable(n.id, "curve", n.curve);
      }
      if (old.bypass !== n.bypass) {
        old.bypass = n.bypass;
        prev.dsp.runtime.setBypass(n.id, Boolean(n.bypass));
      }
      if (old.analog !== n.analog) {
        old.analog = n.analog;
        prev.dsp.runtime.setAnalog(n.id, n.analog, isAnalogFilter(n.t));
      }
      for (const k in n.p) setPartKnob(prev, n.id, k, n.p[k]);
    }
    track.mods.forEach((m: Mapping, i: number) => {
      if (prev.bound.mods[i].depth !== m.depth) {
        prev.bound.mods[i].depth = m.depth;
        prev.dsp.runtime.setModDepth(i, m.depth);
      }
    });
    updateLanes(prev, track);
    invalidateRestCheck(prev as any);
    if (prev.score !== JSON.stringify([track.notes, g.bpm, g.meter, track.bars, g.swing])) {
      this.reschedule(prev);
    }
    return prev;
  }

  /** Switches to `g`, rebuilding the parts whose program changed. */
  set(g: Session, programs?: SessionPrograms) {
    project(g);
    this.g = g;
    this.groove = groove(g);
    this.length = count(g);
    this.delta = 1 / (this.sr * seconds(g));
    this.clock ??= { bank: signalBank(), turn: 0, loop: 0, epoch: 0 };
    this.syncLayerInputs(g);
    this.programs = programs ?? compileSession(g, this.sr, this.programs);

    const build = (
      track: Session,
      prev: ManagedPart | null | undefined,
      place: string,
      isPad = false
    ) => {
      const program = this.programs[place];
      if (!program) throw Error(`No compiled program for ${place}.`);
      if (prev?.signature === program.signature) return this.updateExistingPart(prev, track, g);
      return Object.assign(buildTrack(track, g, prev, this.sr, this.clock, program, isPad), {
        signature: program.signature,
        score: JSON.stringify([track.notes, g.bpm, g.meter, track.bars, g.swing]),
      });
    };

    const split = canSplitConsole(g);
    const mainTrack = split ? mainInstrumentTrack(g) : g;
    this.parts = [mainTrack, ...g.layers].map((track, idx) =>
      build(track, this.parts[idx], `inst${idx}`)
    );
    this.console = split ? build(consoleTrack(g), this.console, "console") : null;
    const local = (
      patch: Patch,
      prev: ManagedPart | null | undefined,
      place: string,
      pads: KitRowSlot[]
    ) => {
      const p = build(kitTrack(patch, g), prev, place, pads.length > 0);
      p.pads = pads;
      return p;
    };

    this.bus = g.kit ? local(g.kit.bus, this.bus, "bus", []) : null;
    this.bar ??= 0;
    if (!this.mode && g.loop && (this.bar < g.loop[0] || this.bar >= g.loop[1])) {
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
    this.kit = buildKitRows(
      g,
      this.sr,
      this.length,
      this.clock.bank,
      this.kit,
      local,
      this.programs
    );
    for (const p of this.parts) {
      p.pads = this.kit.filter((d) => !d.part && d.row.target === p.track.track);
    }
    this.monitor = this.parts[0].stacks[0];
    this.cachedSnapshotKeys[0] = null;
    this.cachedSnapshotKeys[1] = null;
  }

  reschedule(p: ManagedPart) {
    const t = p.track;
    const g = this.g;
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
      if (parts) {
        h.performance.replace(
          parts.map((ss: any) => ss[h.slot] || []),
          h.g
        );
      }
    }
    p.dsp.runtime.writeExternalShared("host.bpm", g.bpm || 120);
    p.dsp.runtime.writeExternalShared("host.delta", this.delta);
  }

  partForFocus(focus: Focus = null): ManagedPart | null | undefined {
    const instIdx = focusInstrumentIndex(focus);
    if (instIdx !== null) return this.parts[instIdx];
    if (focus === "sum") return this.bus;
    return typeof focus === "number" ? this.kit?.[focus]?.part : undefined;
  }

  partForNode(trackIndex: number, nodeId: string): ManagedPart | null | undefined {
    if (trackIndex === 0 && this.console?.track.nodes.some((n: ModuleNode) => n.id === nodeId)) {
      return this.console;
    }
    return this.parts[trackIndex];
  }

  setKnob(id: string, k: string, v: number, focus: Focus = null) {
    const instIdx = focusInstrumentIndex(focus);
    const part = instIdx !== null ? this.partForNode(instIdx, id) : this.partForFocus(focus);
    if (part) setPartKnob(part, id, k, v);
    if (instIdx === 0 && this.console && this.g) {
      const rootNode = this.g.nodes.find((x: ModuleNode) => x.id === id);
      if (rootNode) rootNode.p[k] = v;
    }
  }

  disturb(id: string, i: number, focus: Focus = null) {
    const part = this.partForFocus(focus);
    for (const voice of part?.stacks || []) {
      const ph = (voice.networks[id] as { phases?: Float64Array } | undefined)?.phases;
      if (ph) ph[i] = (ph[i] + 0.43) % 1;
    }
  }

  private trackAt(idx: number): Session {
    return idx === 0 ? this.g : this.parts[idx].track;
  }

  private prepareBlockSilence(): number {
    const countParts = this.parts.length;
    this.instSilent.length = countParts;
    const target = Math.max(0, Math.min(this.scratchInstrument, countParts - 1));
    if (this.mode) {
      for (let idx = 0; idx < countParts; idx++) this.instSilent[idx] = idx !== target;
    } else {
      const anySolo = this.parts.some((_, idx) => Boolean(this.trackAt(idx).solo));
      for (let idx = 0; idx < countParts; idx++) {
        const tr = this.trackAt(idx);
        this.instSilent[idx] = Boolean(tr.muted) || (anySolo && !tr.solo);
      }
    }
    const consoleHost = (this.console ?? this.parts[0])?.stacks?.[0];
    if (consoleHost) {
      consoleHost.inst = this.instPairs;
      consoleHost.instSilent = this.instSilent;
    }
    return target;
  }

  private registerGlobalPlanKey(key: string, isMain: boolean, padKeySet: Set<string>): boolean {
    if (!this.globalSnapshots.has(key)) this.globalSnapshots.set(key, new Float64Array(MAX_BLOCK));
    if (key.startsWith("pad")) {
      padKeySet.add(key);
      if (key.endsWith(".Event")) {
        const pktKey = `${key}:pkt`;
        if (!this.globalSnapshots.has(pktKey)) {
          this.globalSnapshots.set(pktKey, new Float64Array(MAX_BLOCK * 7));
        }
        padKeySet.add(pktKey);
      }
    }
    return !isMain && key.startsWith("mainHeld.");
  }

  private collectGlobalSnapshotKeys(mode: number): {
    padKeys: string[];
    preMainReadsMainHeld: boolean;
  } {
    const padKeySet = new Set<string>();
    let preMainReadsMainHeld = false;
    const allParts: Array<{ part: ManagedPart; isMain: boolean }> = this.parts.map((part, i) => ({
      part,
      isMain: i === 0,
    }));
    if (this.console) allParts.push({ part: this.console, isMain: false });
    if (!mode && this.bus) {
      allParts.push({ part: this.bus, isMain: false });
      for (const d of this.kit) {
        if (d.part) allParts.push({ part: d.part, isMain: false });
      }
    }
    for (const { part, isMain } of allParts) {
      for (const key of part.dsp.getExtPlan(part, mode).referencedGlobals) {
        if (this.registerGlobalPlanKey(key, isMain, padKeySet)) preMainReadsMainHeld = true;
      }
    }
    return { padKeys: [...padKeySet], preMainReadsMainHeld };
  }

  private getGlobalSnapshotKeys(mode: number): {
    padKeys: string[];
    preMainReadsMainHeld: boolean;
  } {
    const cached = this.cachedSnapshotKeys[mode];
    if (cached) return cached;
    const computed = this.collectGlobalSnapshotKeys(mode);
    this.cachedSnapshotKeys[mode] = computed;
    return computed;
  }

  private hasActiveManualKitOutput(): boolean {
    if (!this.kit) return false;
    for (let j = 0; j < this.kit.length; j++) {
      const d = this.kit[j];
      if (d.pendingTrigger) return true;
      if (!d.manualActive) continue;
      if (d.part) {
        if (d.part.events.pool.some((v: { state: string }) => v.state !== "idle")) return true;
        d.manualActive = false;
      } else if (d.age < 1.5) {
        return true;
      } else {
        d.manualActive = false;
      }
    }
    return false;
  }

  hasActiveTriggerOutput(): boolean {
    for (let i = 0; i < this.parts.length; i++) {
      if (this.parts[i].events.hasActiveTriggerVoice()) return true;
    }
    return this.hasActiveManualKitOutput();
  }

  render(L: Float32Array, R: Float32Array) {
    if (!this.g) return;
    const m = this.mode ? 1 : 0;
    const scratchTarget = this.prepareBlockSilence();
    const { padKeys, preMainReadsMainHeld } = this.getGlobalSnapshotKeys(m);
    const total = L.length;
    let cursor = 0;
    while (cursor < total) {
      if (!this.running && this.level < 0.0001 && !this.hasActiveTriggerOutput()) {
        L.fill(0, cursor);
        if (R !== L) R.fill(0, cursor);
        return;
      }
      const maxFrames = !m && preMainReadsMainHeld ? 1 : Math.min(MAX_BLOCK, total - cursor);
      const rendered = this.renderQuantum(L, R, cursor, maxFrames, m, scratchTarget, padKeys);
      cursor += rendered;
    }
  }

  private crossedQuantizedStep(t: number, nextWall: number): "beat" | "1/8" | "1/16" | null {
    const nextT = this.resolveWallTime(nextWall);
    const beatsPerBar = this.g.meter?.[0] || 4;
    if (
      Math.floor((t / this.length) * beatsPerBar) !==
      Math.floor((nextT / this.length) * beatsPerBar)
    ) {
      return "beat";
    }
    if (Math.floor(t / 2) !== Math.floor(nextT / 2)) return "1/8";
    if (Math.floor(t) !== Math.floor(nextT)) return "1/16";
    return null;
  }

  private advanceBarBoundary(m: number): TransportBoundary | null {
    const g = this.g;
    const c = this.clock;
    c.turn++;
    if (m) {
      c.loop++;
      return null;
    }
    this.bar++;
    if (g.loop && this.bar >= g.loop[1]) this.bar = g.loop[0];
    const wrappedLoop = g.loop ? this.bar === g.loop[0] : this.bar % g.bars === 0;
    if (wrappedLoop) c.loop++;
    return wrappedLoop ? "loop" : "bar";
  }

  private advanceTransportStep(wall: number, t: number, m: number): TransportBoundary | null {
    if (!this.running) return null;
    const nextWall = (wall + this.delta) % 1;
    this.pos[m] = nextWall;
    if (nextWall < wall) return this.advanceBarBoundary(m);
    if (m || !this.transitions.hasPendingQuantized()) return null;
    return this.crossedQuantizedStep(t, nextWall);
  }

  private recordTransportFrame(
    f: number,
    m: number,
    wall: number,
    t: number,
    beat: number,
    unit: number,
    baseMainFrame: number,
    padKeys: readonly string[],
    patternOverride?: number
  ): number {
    const g = this.g;
    const c = this.clock;
    const phase = this.groove ? t / this.length : wall;
    const bar = this.bar % g.bars;

    c.time = c.turn * this.length + t;
    c.straight = (c.turn + wall) * this.length;
    c.bar = this.length;
    c.beat = beat;
    c.phase = phase;
    c.running = this.running;
    c.unit = unit;

    const trOff = f * 10;
    this.transport10[trOff] = this.running ? 1 : 0;
    this.transport10[trOff + 1] = c.time;
    this.transport10[trOff + 2] = c.straight;
    this.transport10[trOff + 3] = c.bar;
    this.transport10[trOff + 4] = beat;
    this.transport10[trOff + 5] = unit;
    this.transport10[trOff + 6] = c.epoch;
    this.transport10[trOff + 7] = c.loop;
    this.transport10[trOff + 8] = c.turn;
    this.transport10[trOff + 9] = phase;

    this.phaseBuf[f] = phase;
    this.wallBuf[f] = wall;
    this.localMelodicBuf[f] = m ? phase : bar + phase;
    this.localWallBuf[f] = m ? wall : bar + wall;

    let fired = 0;
    if (!m) {
      const step = stepKitFrame(
        this.kit,
        g,
        this.sr,
        this.bar,
        t,
        this.length,
        this.dr,
        baseMainFrame + f,
        this.kitStepScratch,
        patternOverride,
        this.running
      );
      this.kitLBuf[f] = step.legacyL;
      this.kitRBuf[f] = step.legacyR;
      this.allFiredBits[f] = step.firedBits;
      fired = step.firedBits;
      if (padKeys.length > 0) captureGlobalPadFrame(c.bank, padKeys, this.globalSnapshots, f);
    } else {
      this.kitLBuf[f] = 0;
      this.kitRBuf[f] = 0;
      this.allFiredBits[f] = 0;
    }
    this.drBuf[f * 3] = this.dr[0];
    this.drBuf[f * 3 + 1] = this.dr[1];
    this.drBuf[f * 3 + 2] = this.dr[2];
    const boundary = this.advanceTransportStep(wall, t, m);
    if (boundary && this.transitions.hasPendingQuantized()) {
      this.pendingBoundary = boundary;
    }
    return fired;
  }

  private fillFastTransportBuffers(
    maxFrames: number,
    wall0: number,
    beat: number,
    unit: number,
    targetLevel: number
  ): void {
    const c = this.clock;
    const barMod = this.bar % this.g.bars;
    const { turn, epoch, loop } = c;
    const { length, delta, transport10: tr } = this;
    let lv = this.level;
    let wall = wall0;
    let lastTime = 0;
    let lastWall = wall0;
    for (let f = 0; f < maxFrames; f++) {
      lv = lv + 0.005 * (targetLevel - lv);
      this.levelBuf[f] = lv;
      const time = (turn + wall) * length;
      lastTime = time;
      lastWall = wall;
      const trOff = f * 10;
      tr[trOff] = 1;
      tr[trOff + 1] = time;
      tr[trOff + 2] = time;
      tr[trOff + 3] = length;
      tr[trOff + 4] = beat;
      tr[trOff + 5] = unit;
      tr[trOff + 6] = epoch;
      tr[trOff + 7] = loop;
      tr[trOff + 8] = turn;
      tr[trOff + 9] = wall;
      this.phaseBuf[f] = wall;
      this.wallBuf[f] = wall;
      const local = barMod + wall;
      this.localMelodicBuf[f] = local;
      this.localWallBuf[f] = local;
      wall += delta;
    }
    this.level = lv;
    this.pos[0] = wall;
    c.time = lastTime;
    c.straight = lastTime;
    c.bar = length;
    c.beat = beat;
    c.phase = lastWall;
    c.running = true;
    c.unit = unit;
  }

  private tryRecordFastTransportQuantum(
    maxFrames: number,
    beat: number,
    unit: number,
    targetLevel: number,
    pattern: number
  ): boolean {
    const wall0 = this.pos[0];
    if (wall0 + maxFrames * this.delta >= 1) return false;
    let wallProbe = wall0;
    for (let f = 1; f < maxFrames; f++) wallProbe += this.delta;
    const absStart = (this.bar + wall0) * this.length;
    const absEnd = (this.bar + wallProbe) * this.length;
    const ok = tryFastForwardHitFreeKitBlock(
      this.kit,
      pattern,
      this.sr,
      absStart,
      absEnd,
      maxFrames,
      this.dr,
      this.drBuf,
      this.kitLBuf,
      this.kitRBuf,
      this.allFiredBits
    );
    if (!ok) return false;
    this.fillFastTransportBuffers(maxFrames, wall0, beat, unit, targetLevel);
    return true;
  }

  private resolveWallTime(wall: number): number {
    const raw = wall * this.length;
    return this.groove ? this.groove.position(raw) : raw;
  }

  private shouldStopSlowBeforeChoke(
    checkChoke: boolean,
    f: number,
    t: number,
    cachedPattern: number
  ): boolean {
    return (
      checkChoke &&
      f > 0 &&
      wouldChokePadFire(this.kit, this.g, this.bar, t, this.length, cachedPattern)
    );
  }

  private updateCachedPattern(m: number, cache: { bar: number; pat: number }): number | undefined {
    if (m) return undefined;
    if (this.bar !== cache.bar) {
      cache.bar = this.bar;
      cache.pat = drumNumber(this.g, cache.bar % this.g.bars);
    }
    return cache.pat;
  }

  private recordSlowTransportQuantum(
    L: Float32Array,
    R: Float32Array,
    offset: number,
    maxFrames: number,
    m: number,
    beat: number,
    unit: number,
    targetLevel: number,
    checkChoke: boolean,
    triggerWake: boolean,
    padKeys: readonly string[]
  ): { activeFrames: number; anyPadFiredBits: number; mutedSingle: boolean } {
    const baseMainFrame = this.parts[0].events.frame;
    const cache = { bar: -1, pat: 1 };
    let activeFrames = 0;
    let anyPadFiredBits = 0;
    for (let f = 0; f < maxFrames; f++) {
      const nextLevel = this.level + 0.005 * (targetLevel - this.level);
      if (!this.running && !triggerWake && nextLevel < 0.0001) {
        if (activeFrames > 0) break;
        this.level = nextLevel;
        L[offset] = R[offset] = 0;
        return { activeFrames: 1, anyPadFiredBits: 0, mutedSingle: true };
      }
      const wall = this.pos[m];
      const t = this.resolveWallTime(wall);
      const pat = this.updateCachedPattern(m, cache);
      if (this.shouldStopSlowBeforeChoke(checkChoke, f, t, cache.pat)) break;
      this.level = nextLevel;
      this.levelBuf[f] = nextLevel;
      anyPadFiredBits |= this.recordTransportFrame(
        f,
        m,
        wall,
        t,
        beat,
        unit,
        baseMainFrame,
        padKeys,
        pat
      );
      activeFrames++;
      if (this.pendingBoundary) break;
    }
    return { activeFrames, anyPadFiredBits, mutedSingle: false };
  }

  private applyDrumsTransitionGain(frames: number): void {
    if (!this.transitions.drumsActive) return;
    const dg = this.transitions.drumsBuf;
    for (let f = 0; f < frames; f++) {
      this.kitLBuf[f] *= dg[f];
      this.kitRBuf[f] *= dg[f];
    }
  }

  private flushPendingBoundary(): void {
    if (!this.pendingBoundary) return;
    const boundary = this.pendingBoundary;
    this.pendingBoundary = null;
    this.transitions.onBoundary(this, boundary);
  }

  private renderQuantum(
    L: Float32Array,
    R: Float32Array,
    offset: number,
    maxFrames: number,
    m: number,
    scratchTarget: number,
    padKeys: readonly string[]
  ): number {
    const g = this.g;
    const beat = 16 / g.meter[1];
    const unit = (this.sr * 15) / g.bpm;
    const triggerWake = !this.running && this.hasActiveTriggerOutput();
    const targetLevel = this.running || triggerWake ? g.volume : 0;
    const checkChoke = !m && hasActiveChokePads(this.kit);
    let activeFrames = 0;
    let anyPadFiredBits = 0;

    const canTryFast =
      !m &&
      this.running &&
      !this.groove &&
      maxFrames >= 2 &&
      padKeys.length === 0 &&
      !checkChoke &&
      !this.transitions.hasPendingQuantized() &&
      !hasPendingManualKitHit(this.kit);
    if (canTryFast) {
      const pat = drumNumber(g, this.bar % g.bars);
      if (this.tryRecordFastTransportQuantum(maxFrames, beat, unit, targetLevel, pat)) {
        activeFrames = maxFrames;
      }
    }
    if (activeFrames === 0) {
      const slow = this.recordSlowTransportQuantum(
        L,
        R,
        offset,
        maxFrames,
        m,
        beat,
        unit,
        targetLevel,
        checkChoke,
        triggerWake,
        padKeys
      );
      if (slow.mutedSingle) return 1;
      activeFrames = slow.activeFrames;
      anyPadFiredBits = slow.anyPadFiredBits;
    }

    this.transitions.stepBlock(this, activeFrames);
    const baseHostIn: FrameHostInputs = {
      transport10: this.transport10,
      phaseBuf: this.phaseBuf,
      clipPhaseBuf: this.phaseBuf,
      editFlag: 1,
      baseFamilyClock: 0,
      drBuf: this.drBuf,
      fxGainBufs: this.transitions.fxAnyActive ? this.transitions.fxBufs : undefined,
      globalSnapshots: this.globalSnapshots,
    };
    if (!m && this.bus) this.renderKitAndBus(activeFrames, anyPadFiredBits, baseHostIn);
    if (!m) this.applyDrumsTransitionGain(activeFrames);
    const rootOut = this.renderMelodicParts(activeFrames, m, scratchTarget, baseHostIn);
    this.writeMasterOutput(L, R, offset, activeFrames, m, rootOut);
    this.flushPendingBoundary();
    return activeFrames;
  }

  private mixDirectKitPair(a: number, b: number, f: number, muteMain: boolean): [number, number] {
    const kl = this.kitLBuf[f];
    const kr = this.kitRBuf[f];
    return muteMain ? [kl, kr] : [a + kl, b + kr];
  }

  private writeSpeakerMaster(
    L: Float32Array,
    R: Float32Array,
    offset: number,
    frames: number,
    outL: Float64Array,
    outR: Float64Array,
    legacyInst0Active: boolean
  ): void {
    const lvBuf = this.levelBuf;
    const mActive = this.transitions.masterActive;
    const mBuf = this.transitions.masterBuf;
    const legacyBuf = this.transitions.instBufs[0];
    for (let f = 0; f < frames; f++) {
      let gain = lvBuf[f];
      if (mActive) gain *= mBuf[f];
      if (legacyInst0Active) gain *= legacyBuf[f];
      L[offset + f] = Math.tanh(outL[f]) * gain;
      R[offset + f] = Math.tanh(outR[f]) * gain;
    }
  }

  private writeMasterOutput(
    L: Float32Array,
    R: Float32Array,
    offset: number,
    frames: number,
    m: number,
    rootOut: ManagedPart
  ): void {
    const outL = rootOut.dsp.blockL;
    const outR = rootOut.dsp.blockR;
    const legacyInst0Active = !this.console && this.transitions.instActive[0];
    if (m || rootOut.family.speaker) {
      this.writeSpeakerMaster(L, R, offset, frames, outL, outR, legacyInst0Active);
      return;
    }

    const lvBuf = this.levelBuf;
    const mActive = this.transitions.masterActive;
    const mBuf = this.transitions.masterBuf;
    const legacyBuf = this.transitions.instBufs[0];
    const muteMain = this.instSilent[0];
    const klBuf = this.kitLBuf;
    const krBuf = this.kitRBuf;
    for (let f = 0; f < frames; f++) {
      const kl = klBuf[f];
      const kr = krBuf[f];
      const ig = legacyInst0Active ? legacyBuf[f] : 1;
      const a = muteMain ? kl : outL[f] * ig + kl;
      const b = muteMain ? kr : outR[f] * ig + kr;
      const gain = mActive ? lvBuf[f] * mBuf[f] : lvBuf[f];
      L[offset + f] = Math.tanh(a) * gain;
      R[offset + f] = Math.tanh(b) * gain;
    }
    if (frames > 0) {
      const last = frames - 1;
      [rootOut.a, rootOut.b] = this.mixDirectKitPair(outL[last], outR[last], last, muteMain);
    }
  }

  private fillPartPadFiredMask(part: ManagedPart, frames: number): Uint32Array | undefined {
    if (!part.pads.length) return undefined;
    for (let f = 0; f < frames; f++) {
      const fired = this.allFiredBits[f];
      let pMask = 0;
      if (fired) {
        for (let z = 0; z < part.pads.length; z++) {
          const kitIdx = this.kit.indexOf(part.pads[z]);
          if (kitIdx >= 0 && kitIdx < 32 && (fired >> kitIdx) & 1) {
            pMask |= (1 << z) >>> 0;
          }
        }
      }
      this.partPadMask[f] = pMask;
    }
    return this.partPadMask;
  }

  private renderKitAndBus(
    frames: number,
    anyPadFiredBits: number,
    baseHostIn: FrameHostInputs
  ): void {
    const endLocalWall = this.localWallBuf[frames - 1];
    for (let j = 0; j < this.kit.length; j++) {
      const d = this.kit[j];
      const padPart = d.part;
      if (!padPart) continue;
      const firedInBlock = j < 32 ? Boolean((anyPadFiredBits >> j) & 1) : true;
      if (!firedInBlock && fastForwardSleepingPad(padPart, frames, endLocalWall, this.delta)) {
        continue;
      }
      const timing: StepBlockTiming = {
        mode: 0,
        frames,
        length: this.length,
        delta: this.delta,
        phaseBuf: this.phaseBuf,
        localBuf: this.localMelodicBuf,
        wallBuf: this.localWallBuf,
        drBuf: this.drBuf,
        padFiredMask: this.fillPartPadFiredMask(padPart, frames),
        hostIn: baseHostIn,
      };
      padPart.dsp.stepBlock(padPart, timing);
      if (!d.silent && !d.choked) {
        const pL = padPart.dsp.blockL;
        const pR = padPart.dsp.blockR;
        const gL = d.left ?? 1;
        const gR = d.right ?? 1;
        for (let f = 0; f < frames; f++) {
          this.kitLBuf[f] += pL[f] * gL;
          this.kitRBuf[f] += pR[f] * gR;
        }
      }
    }

    const busPart = this.bus!;
    busPart.dsp.stepBlock(busPart, {
      mode: 0,
      frames,
      length: this.length,
      delta: this.delta,
      phaseBuf: this.phaseBuf,
      localBuf: this.localMelodicBuf,
      wallBuf: this.localWallBuf,
      drBuf: this.drBuf,
      hostIn: { ...baseHostIn, kitLBuf: this.kitLBuf, kitRBuf: this.kitRBuf },
    });
    this.kitLBuf.set(busPart.dsp.blockL.subarray(0, frames), 0);
    this.kitRBuf.set(busPart.dsp.blockR.subarray(0, frames), 0);
  }

  private fillSingleHeldSnapshot(
    dst: Float64Array,
    lead: Float64Array,
    k: number,
    frames: number,
    initialPrev: number
  ): void {
    if (k < 2) {
      for (let f = 0; f < frames; f++) dst[f] = lead[f * 4 + k];
      return;
    }
    let prevVal = initialPrev;
    for (let f = 0; f < frames; f++) {
      if (lead[f * 4] > 0.5) prevVal = lead[f * 4 + k];
      dst[f] = prevVal;
    }
  }

  private captureHeldLeadSnapshots(
    prefix: string,
    part: ManagedPart,
    frames: number,
    silent: boolean
  ): void {
    const lead = part.dsp.leadSnap;
    const fields = ["Gate", "Trigger", "Pitch", "Velocity"] as const;
    for (let k = 0; k < 4; k++) {
      const key = `${prefix}.${fields[k]}`;
      const dst = this.globalSnapshots.get(key);
      if (!dst) continue;
      if (silent) {
        if (k < 2) dst.fill(0, 0, frames);
      } else {
        this.fillSingleHeldSnapshot(dst, lead, k, frames, this.clock.bank[key]?.v ?? 0);
      }
    }
    publishLead(this.clock.bank, part, prefix, silent);
  }

  private copyInstPairStream(idx: number, part: ManagedPart, frames: number): void {
    const dst = this.instPairBufs[idx];
    if (!dst) return;
    if (part.dsp.instoutStereo === null) {
      dst.fill(0, 0, frames * 2);
      this.instStereoFlags[idx] = false;
      this.instPairs[idx] = fallbackPair;
      return;
    }
    const pL = part.dsp.blockL;
    const pR = part.dsp.blockR;
    if (this.transitions.instActive[idx]) {
      const ig = this.transitions.instBufs[idx];
      for (let f = 0; f < frames; f++) {
        dst[f * 2] = pL[f] * ig[f];
        dst[f * 2 + 1] = pR[f] * ig[f];
      }
    } else {
      for (let f = 0; f < frames; f++) {
        dst[f * 2] = pL[f];
        dst[f * 2 + 1] = pR[f];
      }
    }
    this.instStereoFlags[idx] = part.dsp.instoutStereo;
    this.instPairs[idx] = part.family.pair ?? fallbackPair;
  }

  private setMainMonitor = (v: VoiceHost): void => {
    this.monitor = v;
  };

  private stepConsolePart(
    mode: 0 | 1,
    frames: number,
    baseHostIn: FrameHostInputs,
    includeKit: boolean
  ): ManagedPart {
    const con = this.console!;
    con.dsp.stepBlock(con, {
      mode,
      frames,
      length: this.length,
      delta: this.delta,
      phaseBuf: this.phaseBuf,
      localBuf: mode ? this.phaseBuf : this.localMelodicBuf,
      wallBuf: mode ? this.wallBuf : this.localWallBuf,
      drBuf: this.drBuf,
      hostIn: {
        ...baseHostIn,
        ...(includeKit ? { kitLBuf: this.kitLBuf, kitRBuf: this.kitRBuf } : {}),
        instPairsBuf: this.instPairBufs,
        instStereoFlags: this.instStereoFlags,
        instSilentFlags: this.instSilent,
      },
    });
    return con;
  }

  private renderScratchMelodicParts(
    frames: number,
    scratchTarget: number,
    baseHostIn: FrameHostInputs
  ): ManagedPart {
    const scratchTiming = {
      mode: 1 as const,
      frames,
      length: this.length,
      delta: this.delta,
      phaseBuf: this.phaseBuf,
      localBuf: this.phaseBuf,
      wallBuf: this.wallBuf,
      drBuf: this.drBuf,
      hostIn: baseHostIn,
    };
    if (this.console) {
      const focused = this.parts[scratchTarget];
      focused.dsp.stepBlock(focused, {
        ...scratchTiming,
        onMainMonitor: scratchTarget === 0 ? this.setMainMonitor : undefined,
      });
      this.copyInstPairStream(scratchTarget, focused, frames);
      publishLead(this.clock.bank, focused, heldPrefix(scratchTarget), false);
      return this.stepConsolePart(1, frames, baseHostIn, false);
    }
    if (scratchTarget > 0) {
      const focused = this.parts[scratchTarget];
      focused.dsp.stepBlock(focused, scratchTiming);
      this.copyInstPairStream(scratchTarget, focused, frames);
    }
    const root = this.parts[0];
    root.dsp.stepBlock(root, {
      ...scratchTiming,
      hostIn: {
        ...baseHostIn,
        instPairsBuf: this.legacyInstPairBufs,
        instStereoFlags: this.instStereoFlags,
        instSilentFlags: this.instSilent,
      },
      onMainMonitor: this.setMainMonitor,
    });
    publishLead(this.clock.bank, this.parts[scratchTarget], heldPrefix(scratchTarget), false);
    return root;
  }

  private renderMelodicParts(
    frames: number,
    m: number,
    scratchTarget: number,
    baseHostIn: FrameHostInputs
  ): ManagedPart {
    if (m) return this.renderScratchMelodicParts(frames, scratchTarget, baseHostIn);

    const normalTiming = {
      mode: 0 as const,
      frames,
      length: this.length,
      delta: this.delta,
      phaseBuf: this.phaseBuf,
      localBuf: this.localMelodicBuf,
      wallBuf: this.localWallBuf,
      drBuf: this.drBuf,
    };
    for (let idx = 1; idx < this.parts.length; idx++) {
      const extra = this.parts[idx];
      extra.dsp.stepBlock(extra, {
        ...normalTiming,
        padFiredMask: this.fillPartPadFiredMask(extra, frames),
        hostIn: baseHostIn,
      });
      this.copyInstPairStream(idx, extra, frames);
      this.captureHeldLeadSnapshots(heldPrefix(idx), extra, frames, this.instSilent[idx]);
    }
    for (let idx = this.parts.length; idx < 4; idx++) {
      const prefix = heldPrefix(idx);
      this.clock.bank[prefix + ".Gate"].v = 0;
      this.clock.bank[prefix + ".Trigger"].v = 0;
    }

    const root = this.parts[0];
    if (this.console) {
      root.dsp.stepBlock(root, {
        ...normalTiming,
        padFiredMask: this.fillPartPadFiredMask(root, frames),
        hostIn: baseHostIn,
        onMainMonitor: this.setMainMonitor,
      });
      this.copyInstPairStream(0, root, frames);
      this.captureHeldLeadSnapshots("mainHeld", root, frames, this.instSilent[0]);
      return this.stepConsolePart(0, frames, baseHostIn, true);
    }

    root.dsp.stepBlock(root, {
      ...normalTiming,
      padFiredMask: this.fillPartPadFiredMask(root, frames),
      hostIn: {
        ...baseHostIn,
        kitLBuf: this.kitLBuf,
        kitRBuf: this.kitRBuf,
        instPairsBuf: this.legacyInstPairBufs,
        instStereoFlags: this.instStereoFlags,
        instSilentFlags: this.instSilent,
      },
      onMainMonitor: this.setMainMonitor,
    });
    this.captureHeldLeadSnapshots("mainHeld", root, frames, this.instSilent[0]);
    return root;
  }
}
