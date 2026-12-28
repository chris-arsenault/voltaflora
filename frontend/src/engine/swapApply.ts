import type { MusicalControl, SwapPayload } from "../audio/protocol";
import {
  addInstrument,
  isConsoleNode,
  replaceInstrument,
  syncConsoleChannels,
} from "../library/multiInstrument";
import { expand, resizeSong } from "../sequencing/patterns";
import { seconds } from "../sequencing/rhythm";
import type { Ensemble } from "./ensemble";
import type { Session } from "./model";
import { owner } from "./voices";

type SeqTrack = NonNullable<SwapPayload["sequence"]>["tracks"][number];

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

function copyInstNoteMeta(target: Session, instNotes: NonNullable<SwapPayload["instNotes"]>): void {
  if (instNotes.clip !== undefined) target.clip = instNotes.clip;
  if (instNotes.offset !== undefined) target.offset = instNotes.offset;
  if (instNotes.repeats !== undefined) target.repeats = instNotes.repeats;
  if (instNotes.notesName !== undefined) target.notesName = instNotes.notesName;
}

function applyInstNotes(
  g: Session,
  slot: number,
  instNotes: NonNullable<SwapPayload["instNotes"]>
): void {
  const target = slot === 0 ? g : g.layers[slot - 1];
  if (!target) return;
  if (instNotes.meter) g.meter = structuredClone(instNotes.meter);
  const nextBars = Math.max(g.bars, instNotes.bars ?? g.bars);
  if (instNotes.patterns) {
    target.patterns = structuredClone(instNotes.patterns);
    target.notes[0] = [];
  } else if (instNotes.notes) {
    delete target.patterns;
    target.notes[0] = structuredClone(instNotes.notes);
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
  setOptionalField(target, key, value ? structuredClone(value) : undefined);
}

function applyDrumsSwap(g: Session, payload: NonNullable<SwapPayload["drums"]>): void {
  if (payload.meter) g.meter = structuredClone(payload.meter);
  if (payload.drums) g.drums = structuredClone(payload.drums);
  if (payload.drumPatterns !== undefined)
    setClonedOptional(g, "drumPatterns", payload.drumPatterns);
  if (payload.kit !== undefined) setClonedOptional(g, "kit", payload.kit);
  if (payload.drumsName !== undefined) g.drumsName = payload.drumsName;
  const nextBars = Math.max(g.bars, payload.bars ?? g.bars);
  if (nextBars !== g.bars || payload.meter) resizeSong(g, nextBars);
}

function applySequenceTrack(tr: Session, g: Session, incoming: SeqTrack | undefined): void {
  tr.bars = g.bars;
  tr.meter = structuredClone(g.meter);
  tr.bpm = g.bpm;
  if (!incoming) {
    tr.patterns = { order: Array.from({ length: g.bars }, () => 0), bank: {} };
    tr.notes[0] = [];
    tr.clip = true;
    return;
  }
  if (incoming.patterns) {
    tr.patterns = structuredClone(incoming.patterns);
    tr.notes[0] = [];
    expand(tr);
  } else {
    delete tr.patterns;
    tr.notes[0] = structuredClone(incoming.notes);
  }
  tr.clip = incoming.clip;
  if (incoming.offset !== undefined) tr.offset = incoming.offset;
  if (incoming.repeats !== undefined) tr.repeats = incoming.repeats;
  if (incoming.notesName !== undefined) tr.notesName = incoming.notesName;
}

function applySequenceSwap(g: Session, seq: NonNullable<SwapPayload["sequence"]>): void {
  g.bpm = seq.bpm;
  g.bars = seq.bars;
  g.meter = structuredClone(seq.meter);
  setOptionalField(g, "swing", seq.swing ? structuredClone(seq.swing) : undefined);
  setOptionalField(g, "loop", seq.loop ? structuredClone(seq.loop) : undefined);
  g.drums = structuredClone(seq.drums);
  setOptionalField(
    g,
    "drumPatterns",
    seq.drumPatterns ? structuredClone(seq.drumPatterns) : undefined
  );
  while (g.layers.length < seq.tracks.length - 1) addInstrument(g);
  const allTracks = [g, ...g.layers];
  for (let i = 0; i < allTracks.length; i++) {
    applySequenceTrack(allTracks[i], g, seq.tracks[i]);
  }
  syncConsoleChannels(g);
}

function applyProjectSwap(engine: Ensemble, next: Session, programs: Ensemble["programs"]): void {
  engine.set(next, programs);
  engine.bar = next.loop?.[0] ?? 0;
  engine.pos[0] = 0;
  for (const part of engine.parts) {
    part.events.transpose = 0;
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
