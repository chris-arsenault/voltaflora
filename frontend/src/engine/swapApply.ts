import type { MusicalControl, SwapPayload, TriggerPayload } from "../audio/protocol";
import {
  addInstrument,
  isConsoleNode,
  replaceInstrument,
  syncConsoleChannels,
} from "../library/multiInstrument";
import { degreeToPitch, snapPitchToScale } from "../sequencing/keyMap";
import { expand, resizeSong } from "../sequencing/patterns";
import { seconds } from "../sequencing/rhythm";
import { qp } from "../sequencing/scales";
import { cloneData } from "./clone";
import type { Ensemble } from "./ensemble";
import { triggerKitPad } from "./kitSchedule";
import type { Session } from "./model";
import { clamp } from "./values";
import { owner } from "./voices";

type SeqTrack = NonNullable<SwapPayload["sequence"]>["tracks"][number];
let triggerSerial = 0;

function setOptionalField<K extends keyof Session>(
  target: Session,
  key: K,
  value: Session[K] | undefined
): void {
  if (value !== undefined) target[key] = value;
  else delete target[key];
}

function applyTempoChange(engine: Ensemble, bpm: number): void {
  const g = engine.g;
  g.bpm = bpm;
  engine.delta = 1 / (engine.sr * seconds(g));
  for (const part of engine.parts) engine.reschedule(part);
  if (engine.console) engine.reschedule(engine.console);
  for (const slot of engine.kit ?? []) {
    if (!slot.part) slot.event.duration = Math.round((0.45 * engine.sr * 15) / g.bpm);
  }
}

function applyTransposeChange(engine: Ensemble, semitones: number, instrument?: number): void {
  if (instrument !== undefined) {
    const part = engine.parts[instrument];
    if (part) part.events.transpose = semitones;
    return;
  }
  for (const part of engine.parts) part.events.transpose = semitones;
}

function applyKeyChange(engine: Ensemble, ctrl: MusicalControl): void {
  const targets =
    ctrl.instrument !== undefined ? [engine.parts[ctrl.instrument]].filter(Boolean) : engine.parts;
  for (const part of targets) {
    if (ctrl.key === null) {
      part.events.keyMap = null;
    } else if (ctrl.key) {
      part.events.keyMap = {
        from: ctrl.fromKey,
        to: ctrl.key,
        mode: ctrl.remapMode ?? "degree",
      };
    }
  }
}

function applyLoopChange(engine: Ensemble, loop: [number, number] | null | undefined): void {
  const g = engine.g;
  if (loop) g.loop = [loop[0], loop[1]];
  else delete g.loop;
  if (engine.mode || !g.loop) return;
  if (engine.bar >= g.loop[0] && engine.bar < g.loop[1]) return;
  engine.bar = g.loop[0];
  engine.pos[0] = 0;
  for (const part of engine.parts) part.events.restart = true;
  for (const pad of engine.kit ?? []) {
    pad.prev = Infinity;
    pad.age = 9;
  }
}

function applyInstPatternChange(engine: Ensemble, idx: number, order: readonly number[]): void {
  const g = engine.g;
  const track = idx === 0 ? g : g.layers[idx - 1];
  const part = engine.parts[idx];
  if (!track?.patterns || !part) return;
  track.patterns.order = [...order];
  expand(track);
  if (idx === 0 && engine.console) part.track.notes = g.notes;
  engine.reschedule(part);
}

const MUSICAL_HANDLERS: Record<
  MusicalControl["kind"],
  (engine: Ensemble, ctrl: MusicalControl) => void
> = {
  tempo: (engine, ctrl) => {
    if (typeof ctrl.bpm === "number") applyTempoChange(engine, ctrl.bpm);
  },
  transpose: (engine, ctrl) => {
    if (typeof ctrl.semitones === "number") {
      applyTransposeChange(engine, ctrl.semitones, ctrl.instrument);
    }
  },
  key: (engine, ctrl) => applyKeyChange(engine, ctrl),
  loop: (engine, ctrl) => applyLoopChange(engine, ctrl.loop),
  instPattern: (engine, ctrl) => {
    if (ctrl.order && ctrl.instrument !== undefined) {
      applyInstPatternChange(engine, ctrl.instrument, ctrl.order);
    }
  },
  drumPattern: (engine, ctrl) => {
    if (ctrl.order && engine.g.drumPatterns) engine.g.drumPatterns.order = [...ctrl.order];
  },
};

export function applyMusicalControl(engine: Ensemble, ctrl: MusicalControl): void {
  if (!engine.g) return;
  MUSICAL_HANDLERS[ctrl.kind](engine, ctrl);
}

function resolveTriggerPitches(
  trigger: Extract<TriggerPayload, { kind: "note" }>,
  part: Ensemble["parts"][number]
): number[] {
  const baseKey = part.events.keyMap?.to ?? part.events.sourceKey;
  const transpose = Number.isFinite(part.events.transpose) ? part.events.transpose : 0;
  if (trigger.degrees?.length) {
    const rawOct = Number.isFinite(trigger.octave) ? trigger.octave! : 4;
    const octave = Math.max(-1, Math.min(9, Math.round(rawOct)));
    return trigger.degrees
      .filter(Number.isFinite)
      .map((d) =>
        Math.max(0, Math.min(127, qp(degreeToPitch(Math.round(d), baseKey, octave) + transpose)))
      );
  }
  if (!trigger.pitches?.length) return [];
  const finite = trigger.pitches.filter(Number.isFinite);
  if (trigger.inKey === false) {
    return finite.map((raw) => Math.max(0, Math.min(127, qp(raw))));
  }
  const semi = Math.round(transpose);
  const frac = transpose - semi;
  const effectiveKey = {
    root: (((baseKey.root + semi) % 12) + 12) % 12,
    scale: baseKey.scale,
  };
  return finite.map((raw) =>
    Math.max(0, Math.min(127, qp(snapPitchToScale(raw - frac, effectiveKey) + frac)))
  );
}

function resolveTriggerDurationFrames(
  engine: Ensemble,
  trigger: Extract<TriggerPayload, { kind: "note" }>
): number {
  if (trigger.durationSixteenths != null && Number.isFinite(trigger.durationSixteenths)) {
    return Math.max(1, Math.round((trigger.durationSixteenths * engine.sr * 15) / engine.g.bpm));
  }
  const sec =
    trigger.durationSec != null && Number.isFinite(trigger.durationSec)
      ? trigger.durationSec
      : 0.25;
  return Math.max(1, Math.round(sec * engine.sr));
}

export function applyTriggerPayload(engine: Ensemble, trigger: TriggerPayload): void {
  if (!engine.g) return;
  if (trigger.kind === "drum") {
    triggerKitPad(engine.kit, trigger.pad, trigger.velocity);
    return;
  }
  const part = engine.parts[trigger.instrument];
  if (!part) return;
  const pitches = resolveTriggerPitches(trigger, part);
  if (!pitches.length) return;
  const durFrames = resolveTriggerDurationFrames(engine, trigger);
  const velocity = clamp(Number.isFinite(trigger.velocity) ? trigger.velocity : 0.8);
  for (const pitch of pitches) {
    const id = "trig/" + ++triggerSerial;
    part.events.on({
      source: "trigger",
      id,
      pitch,
      velocity,
      start: 0,
      off: durFrames,
      end: durFrames,
      duration: durFrames,
      mark: {},
    });
  }
}

function applyConsolePatch(g: Session, fxConsole: NonNullable<SwapPayload["fxConsole"]>): void {
  const synthNodes = g.nodes.filter((n) => !isConsoleNode(n));
  const synthIds = new Set(synthNodes.map((n) => n.id));
  const synthWires = g.wires.filter(([, dst]) => dst === "strips.Main" || synthIds.has(owner(dst)));
  const synthMods = g.mods.filter((m) => synthIds.has(owner(m.dest)));
  const synthLanes = [0, 1].map((mode) =>
    (g.lanes?.[mode] ?? []).filter((l) => synthIds.has(owner(l.dest)))
  );
  g.nodes = [...synthNodes, ...fxConsole.nodes];
  g.wires = [...synthWires, ...fxConsole.wires];
  g.mods = [...synthMods, ...fxConsole.mods];
  g.lanes = [
    [...synthLanes[0], ...fxConsole.lanes[0]],
    [...synthLanes[1], ...fxConsole.lanes[1]],
  ];
}

function syncSwappedField<K extends keyof Session>(
  target: Session,
  field: K,
  value: Session[K] | undefined,
  replace: boolean
): void {
  if (value !== undefined) target[field] = cloneData(value);
  else if (replace) delete target[field];
}

function copyInstNoteMeta(target: Session, instNotes: NonNullable<SwapPayload["instNotes"]>): void {
  if (instNotes.clip !== undefined) target.clip = instNotes.clip;
  if (instNotes.offset !== undefined) target.offset = instNotes.offset;
  if (instNotes.repeats !== undefined) target.repeats = instNotes.repeats;
  if (instNotes.notesName !== undefined) target.notesName = instNotes.notesName;
  const replace = Boolean(instNotes.notes || instNotes.patterns);
  syncSwappedField(target, "key", instNotes.key, replace);
  syncSwappedField(target, "gen", instNotes.gen, replace);
}

function applyInstNotes(
  g: Session,
  slot: number,
  instNotes: NonNullable<SwapPayload["instNotes"]>
): void {
  const target = slot === 0 ? g : g.layers[slot - 1];
  if (!target) return;
  if (instNotes.meter) g.meter = cloneData(instNotes.meter);
  const nextBars = Math.max(g.bars, instNotes.bars ?? g.bars);
  if (instNotes.patterns) {
    target.patterns = cloneData(instNotes.patterns);
    target.notes[0] = [];
  } else if (instNotes.notes) {
    delete target.patterns;
    target.notes[0] = cloneData(instNotes.notes);
  }
  copyInstNoteMeta(target, instNotes);
  resizeSong(g, nextBars);
  if (target.patterns) expand(target);
}

function setClonedOptional<K extends keyof Session>(
  target: Session,
  key: K,
  value: Session[K] | undefined
): void {
  setOptionalField(target, key, value ? cloneData(value) : undefined);
}

function applyDrumsSwap(g: Session, payload: NonNullable<SwapPayload["drums"]>): void {
  if (payload.meter) g.meter = cloneData(payload.meter);
  if (payload.drums) g.drums = cloneData(payload.drums);
  if (payload.drumPatterns !== undefined)
    setClonedOptional(g, "drumPatterns", payload.drumPatterns);
  if (payload.kit !== undefined) setClonedOptional(g, "kit", payload.kit);
  if (payload.drumsName !== undefined) g.drumsName = payload.drumsName;
  const nextBars = Math.max(g.bars, payload.bars ?? g.bars);
  if (nextBars !== g.bars || payload.meter) resizeSong(g, nextBars);
}

function applySequenceTrack(tr: Session, g: Session, incoming: SeqTrack | undefined): void {
  tr.bars = g.bars;
  tr.meter = cloneData(g.meter);
  tr.bpm = g.bpm;
  if (!incoming) {
    tr.patterns = { order: Array.from({ length: g.bars }, () => 0), bank: {} };
    tr.notes[0] = [];
    tr.clip = true;
    delete tr.key;
    delete tr.gen;
    return;
  }
  if (incoming.patterns) {
    tr.patterns = cloneData(incoming.patterns);
    tr.notes[0] = [];
    expand(tr);
  } else {
    delete tr.patterns;
    tr.notes[0] = cloneData(incoming.notes);
  }
  tr.clip = incoming.clip;
  if (incoming.offset !== undefined) tr.offset = incoming.offset;
  if (incoming.repeats !== undefined) tr.repeats = incoming.repeats;
  if (incoming.notesName !== undefined) tr.notesName = incoming.notesName;
  setOptionalField(tr, "key", incoming.key ? cloneData(incoming.key) : undefined);
  setOptionalField(tr, "gen", incoming.gen ? cloneData(incoming.gen) : undefined);
}

function applySequenceSwap(g: Session, seq: NonNullable<SwapPayload["sequence"]>): void {
  g.bpm = seq.bpm;
  g.bars = seq.bars;
  g.meter = cloneData(seq.meter);
  setOptionalField(g, "swing", seq.swing ? cloneData(seq.swing) : undefined);
  setOptionalField(g, "loop", seq.loop ? cloneData(seq.loop) : undefined);
  g.drums = cloneData(seq.drums);
  setOptionalField(g, "drumPatterns", seq.drumPatterns ? cloneData(seq.drumPatterns) : undefined);
  while (g.layers.length < seq.tracks.length - 1) addInstrument(g);
  const allTracks = [g, ...g.layers];
  for (let i = 0; i < allTracks.length; i++) {
    applySequenceTrack(allTracks[i], g, seq.tracks[i]);
  }
  syncConsoleChannels(g);
}

function applyProjectSwap(engine: Ensemble, next: Session, programs: Ensemble["programs"]): void {
  engine.set(next, programs);
  engine.clock.epoch++;
  engine.clock.turn = engine.clock.loop = 0;
  engine.bar = next.loop?.[0] ?? 0;
  engine.pos[0] = 0;
  for (const part of engine.parts) {
    part.events.transpose = 0;
    part.events.keyMap = null;
    part.events.restart = true;
  }
  for (const pad of engine.kit ?? []) {
    pad.prev = Infinity;
    pad.age = 9;
  }
}

function applyScopedSwap(
  g: Session,
  payload: SwapPayload,
  onClearRamps: (filter: "all" | { slot: number } | "staleConsole") => void
): boolean {
  if (payload.scope.startsWith("inst")) {
    const slot = Number(payload.scope.slice(4));
    if (payload.instPatch) {
      onClearRamps({ slot });
      replaceInstrument(g, slot, payload.instPatch);
    }
    if (payload.instNotes) applyInstNotes(g, slot, payload.instNotes);
    return true;
  }
  if (payload.scope === "drums" && payload.drums) {
    applyDrumsSwap(g, payload.drums);
    return true;
  }
  if (payload.fxConsole) {
    applyConsolePatch(g, payload.fxConsole);
    onClearRamps("staleConsole");
    return true;
  }
  if (payload.scope === "sequence" && payload.sequence) {
    applySequenceSwap(g, payload.sequence);
    return true;
  }
  return false;
}

export function applySwapPayload(
  engine: Ensemble,
  payload: SwapPayload,
  onClearRamps: (filter: "all" | { slot: number } | "staleConsole") => void
): void {
  const programs = payload.programs ? { ...engine.programs, ...payload.programs } : engine.programs;
  if (payload.scope === "project" && payload.g) {
    onClearRamps("all");
    applyProjectSwap(engine, payload.g, programs);
    return;
  }
  if (engine.g && applyScopedSwap(engine.g, payload, onClearRamps)) {
    engine.set(engine.g, programs);
  }
}
