import type {
  MusicalControl,
  Quantize,
  SwapPayload,
  TriggerPayload,
  TriggerQuantize,
} from "../audio/protocol";
import { sounds } from "../documents/musicText";
import { readDocument } from "../documents/recipe";
import { instrumentAt } from "../library/multiInstrument";
import {
  normalizeKeySpec,
  parseNotePitch,
  type KeySpec,
  type RemapMode,
  type ResolvedKey,
} from "../sequencing/keyMap";
import { cloneData } from "./clone";
import type { ModuleNode, Session } from "./model";
import type { DrumTrigger, MusicalQuantize, NoteTrigger, TriggerDuration } from "./synthTypes";

export type KnobTarget = { index: number; node: ModuleNode; key: string };
export type ParsedDoc = Record<string, unknown> & { kind: string };

export function collectControls(session: Session): Map<string, KnobTarget> {
  const targets = new Map<string, KnobTarget>();
  [session, ...session.layers].forEach((track, index) => {
    const prefix = index ? `${index + 1}/` : "";
    const automated = new Set(track.lanes[0].filter((lane) => lane.on).map((lane) => lane.dest));
    for (const node of track.nodes) {
      for (const key of Object.keys(node.p)) {
        const dest = `${node.id}.${key}`;
        if (!automated.has(dest)) targets.set(prefix + dest, { index, node, key });
      }
    }
  });
  return targets;
}

export function assertFade(fade: number | undefined): number {
  if (fade === undefined) return 0;
  if (!Number.isFinite(fade) || fade < 0) throw Error("Invalid fade duration.");
  return fade;
}

export function assertQuantize<T extends Quantize>(value: T | undefined, allowed: readonly T[]): T {
  const q = (value ?? "immediate") as T;
  if (!allowed.includes(q)) throw Error("Invalid quantize boundary: " + String(q));
  return q;
}

export function parseDocKind(text: string, allowed: readonly string[]): ParsedDoc {
  const doc = readDocument(text) as ParsedDoc;
  if (!allowed.includes(doc.kind)) {
    throw Error(`Expected a Voltaflora ${allowed.join(" or ")} document.`);
  }
  return doc;
}

export function parseDualDoc<A extends string, B extends string>(
  input: string | Partial<Record<A | B, string>>,
  firstKey: A,
  secondKey: B
): { first: ParsedDoc | null; second: ParsedDoc | null } {
  if (typeof input === "string") {
    const parsed = parseDocKind(input, [firstKey, secondKey]);
    return parsed.kind === firstKey
      ? { first: parsed, second: null }
      : { first: null, second: parsed };
  }
  const aText = input?.[firstKey];
  const bText = input?.[secondKey];
  if (aText === undefined && bText === undefined) {
    throw Error(`Provide a ${firstKey} document, a ${secondKey} document, or both.`);
  }
  return {
    first: aText !== undefined ? parseDocKind(aText, [firstKey]) : null,
    second: bText !== undefined ? parseDocKind(bText, [secondKey]) : null,
  };
}

export function resolvePatternOrder(
  pattern: number | readonly number[],
  bars: number,
  bank: Record<string, unknown> | undefined
): number[] {
  const raw = typeof pattern === "number" ? [pattern] : [...pattern];
  if (!raw.length) throw Error("Pattern selection cannot be empty.");
  for (const n of raw) {
    if (!Number.isInteger(n) || n < 0 || n > 16) {
      throw Error("Invalid pattern number: " + String(n));
    }
    if (n > 0 && !bank?.[n]) {
      throw Error("Pattern " + n + " does not exist in this project.");
    }
  }
  return Array.from({ length: bars }, (_, i) => raw[i % raw.length]);
}

export function buildInstNotesPayload(
  nextSession: Session,
  slotIndex: number
): NonNullable<SwapPayload["instNotes"]> {
  const track = instrumentAt(nextSession, slotIndex);
  return {
    notes: cloneData(track.notes[0]),
    patterns: track.patterns ? cloneData(track.patterns) : undefined,
    clip: track.clip,
    bars: nextSession.bars,
    meter: cloneData(nextSession.meter),
    offset: track.offset,
    repeats: track.repeats,
    notesName: track.notesName,
    ...(track.key ? { key: cloneData(track.key) } : {}),
    ...(track.gen ? { gen: cloneData(track.gen) } : {}),
  };
}

export function buildDrumsPayload(nextSession: Session): NonNullable<SwapPayload["drums"]> {
  return {
    drums: cloneData(nextSession.drums),
    drumPatterns: nextSession.drumPatterns ? cloneData(nextSession.drumPatterns) : undefined,
    kit: nextSession.kit ? cloneData(nextSession.kit) : undefined,
    bars: nextSession.bars,
    meter: cloneData(nextSession.meter),
    drumsName: nextSession.drumsName,
  };
}

export function buildSequencePayload(nextSession: Session): NonNullable<SwapPayload["sequence"]> {
  const allTracks = [nextSession, ...nextSession.layers];
  return {
    bpm: nextSession.bpm,
    bars: nextSession.bars,
    meter: cloneData(nextSession.meter),
    swing: nextSession.swing ? cloneData(nextSession.swing) : undefined,
    loop: nextSession.loop ? cloneData(nextSession.loop) : undefined,
    drums: cloneData(nextSession.drums),
    drumPatterns: nextSession.drumPatterns ? cloneData(nextSession.drumPatterns) : undefined,
    tracks: allTracks.map((tr) => ({
      notes: cloneData(tr.notes[0]),
      patterns: tr.patterns ? cloneData(tr.patterns) : undefined,
      clip: tr.clip,
      offset: tr.offset,
      repeats: tr.repeats,
      notesName: tr.notesName,
      ...(tr.key ? { key: cloneData(tr.key) } : {}),
      ...(tr.gen ? { gen: cloneData(tr.gen) } : {}),
    })),
  };
}

const TRIGGER_QUANTIZE: readonly TriggerQuantize[] = ["immediate", "1/16", "1/8", "beat", "bar"];
const DURATION_SIXTEENTHS: Record<string, number> = {
  "1/16": 1,
  "1/8": 2,
  "1/4": 4,
  "1/2": 8,
  "1/1": 16,
};

export function assertTriggerQuantize(value: TriggerQuantize | undefined): TriggerQuantize {
  const q = value ?? "immediate";
  if (!TRIGGER_QUANTIZE.includes(q)) throw Error("Invalid trigger quantize boundary: " + String(q));
  return q;
}

export interface StoredKeyMap {
  from?: ResolvedKey;
  to: ResolvedKey;
  mode: RemapMode;
}

export function buildKeyControl(
  key: KeySpec | null,
  from: KeySpec | undefined,
  mode: RemapMode | undefined,
  instrument: number | undefined,
  quantize: MusicalQuantize
): { entry: StoredKeyMap | null; control: MusicalControl } {
  const normalized = key === null ? null : normalizeKeySpec(key);
  const fromKey = from !== undefined ? normalizeKeySpec(from) : undefined;
  const remapMode = mode !== undefined ? assertRemapMode(mode) : undefined;
  const entry = normalized ? { from: fromKey, to: normalized, mode: remapMode ?? "degree" } : null;
  const control: MusicalControl = {
    kind: "key",
    key: normalized,
    ...(fromKey ? { fromKey } : {}),
    ...(remapMode ? { remapMode } : {}),
    instrument,
    quantize,
  };
  return { entry, control };
}

export function buildInitialMusical(
  count: number,
  keyBySlot: ReadonlyArray<StoredKeyMap | null>,
  transposeBySlot: ReadonlyArray<number>
): MusicalControl[] {
  const initial: MusicalControl[] = [];
  for (let i = 0; i < count; i++) {
    const entry = keyBySlot[i];
    if (!entry) continue;
    initial.push({
      kind: "key",
      instrument: i,
      key: { root: entry.to.root, scale: entry.to.scale },
      ...(entry.from ? { fromKey: { root: entry.from.root, scale: entry.from.scale } } : {}),
      remapMode: entry.mode,
      quantize: "immediate",
    });
  }
  for (let i = 0; i < count; i++) {
    if (transposeBySlot[i] !== 0) {
      initial.push({
        kind: "transpose",
        instrument: i,
        semitones: transposeBySlot[i],
        quantize: "immediate",
      });
    }
  }
  return initial;
}

export function assertRemapMode(mode: RemapMode): RemapMode {
  if (mode !== "degree" && mode !== "nearest") {
    throw Error(`Invalid remap mode "${String(mode)}": expected "degree" or "nearest".`);
  }
  return mode;
}

function assertVelocity(value: number | undefined, fallback: number): number {
  const vel = value ?? fallback;
  if (typeof vel !== "number" || !Number.isFinite(vel) || vel < 0 || vel > 1) {
    throw Error("Velocity must be a finite number between 0 and 1.");
  }
  return vel;
}

function resolveTriggerDuration(
  duration: TriggerDuration | undefined
): { durationSec: number } | { durationSixteenths: number } {
  if (duration === undefined) return { durationSec: 0.25 };
  if (typeof duration === "string") {
    if (!Object.hasOwn(DURATION_SIXTEENTHS, duration)) {
      throw Error(`Invalid trigger duration "${duration}".`);
    }
    return { durationSixteenths: DURATION_SIXTEENTHS[duration] };
  }
  if (
    typeof duration !== "number" ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > 30
  ) {
    throw Error("Trigger duration must be a finite number > 0 and <= 30 seconds.");
  }
  return { durationSec: duration };
}

function matchLabel(value: unknown, needle: string): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === needle;
}

function resolveDrumPadByName(drum: string, session: Session): number {
  const needle = drum.trim().toLowerCase();
  if (!needle) throw Error("Drum name cannot be empty.");
  const rows = session.drums;
  const byRowName = rows.findIndex((row) => matchLabel(row.name, needle));
  if (byRowName >= 0) return byRowName;
  const kitPads = session.kit?.pads as Array<{ patch?: { name?: string } }> | undefined;
  const byKitName = rows.findIndex((_, idx) => matchLabel(kitPads?.[idx]?.patch?.name, needle));
  if (byKitName >= 0) return byKitName;
  const bySound = rows.findIndex((row) => matchLabel(sounds[row.sound], needle));
  if (bySound >= 0) return bySound;
  throw Error(`Unknown drum pad "${drum}".`);
}

function resolveDrumPad(drum: number | string, session: Session): number {
  if (typeof drum === "number") {
    if (!Number.isInteger(drum) || drum < 1 || drum > session.drums.length) {
      throw Error(`Drum pad must be an integer between 1 and ${session.drums.length}.`);
    }
    return drum - 1;
  }
  if (typeof drum === "string") return resolveDrumPadByName(drum, session);
  throw Error("Drum trigger requires a pad number or drum name.");
}

export function buildDrumTriggerPayload(
  spec: DrumTrigger,
  session: Session,
  quantize: TriggerQuantize
): TriggerPayload {
  const mixed = spec as Partial<NoteTrigger>;
  if (mixed.degree !== undefined || mixed.pitch !== undefined) {
    throw Error("Drum trigger cannot also specify degree or pitch.");
  }
  const velocity = assertVelocity(spec.velocity, 0.9);
  const pad = resolveDrumPad(spec.drum, session);
  return { kind: "drum", pad, velocity, quantize };
}

function parseDegreeList(raw: number | readonly number[]): number[] {
  const list = Array.isArray(raw) ? [...raw] : [raw];
  if (!list.length) throw Error("Trigger degree list cannot be empty.");
  for (const d of list) {
    if (typeof d !== "number" || !Number.isInteger(d)) {
      throw Error(`Invalid scale degree ${String(d)}: expected a finite integer.`);
    }
  }
  return list;
}

function parsePitchList(raw: number | string | readonly (number | string)[]): number[] {
  const list = Array.isArray(raw) ? [...raw] : [raw];
  if (!list.length) throw Error("Trigger pitch list cannot be empty.");
  return list.map((p) => parseNotePitch(p));
}

function assertOctave(octave: number | undefined): number {
  const oct = octave ?? 4;
  if (typeof oct !== "number" || !Number.isInteger(oct) || oct < -1 || oct > 9) {
    throw Error(`Invalid octave ${String(oct)}: expected an integer between -1 and 9.`);
  }
  return oct;
}

export function buildNoteTriggerPayload(
  spec: NoteTrigger,
  instrument: number,
  quantize: TriggerQuantize
): TriggerPayload {
  const hasDegree = spec.degree !== undefined;
  const hasPitch = spec.pitch !== undefined;
  if (hasDegree === hasPitch) {
    throw Error("Note trigger must specify either degree or pitch (not both).");
  }
  const velocity = assertVelocity(spec.velocity, 0.85);
  const dur = resolveTriggerDuration(spec.duration);
  const inKey = spec.inKey ?? true;
  if (hasDegree) {
    return {
      kind: "note",
      instrument,
      degrees: parseDegreeList(spec.degree!),
      octave: assertOctave(spec.octave),
      inKey,
      velocity,
      ...dur,
      quantize,
    };
  }
  return {
    kind: "note",
    instrument,
    pitches: parsePitchList(spec.pitch!),
    inKey,
    velocity,
    ...dur,
    quantize,
  };
}
