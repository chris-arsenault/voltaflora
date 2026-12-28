import type { Quantize, SwapPayload } from "../audio/protocol";
import { readDocument } from "../documents/recipe";
import { instrumentAt } from "../library/multiInstrument";
import type { ModuleNode, Session } from "./model";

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
    notes: structuredClone(track.notes[0]),
    patterns: track.patterns ? structuredClone(track.patterns) : undefined,
    clip: track.clip,
    bars: nextSession.bars,
    meter: structuredClone(nextSession.meter),
    offset: track.offset,
    repeats: track.repeats,
    notesName: track.notesName,
  };
}

export function buildDrumsPayload(nextSession: Session): NonNullable<SwapPayload["drums"]> {
  return {
    drums: structuredClone(nextSession.drums),
    drumPatterns: nextSession.drumPatterns ? structuredClone(nextSession.drumPatterns) : undefined,
    kit: nextSession.kit ? structuredClone(nextSession.kit) : undefined,
    bars: nextSession.bars,
    meter: structuredClone(nextSession.meter),
    drumsName: nextSession.drumsName,
  };
}

export function buildSequencePayload(nextSession: Session): NonNullable<SwapPayload["sequence"]> {
  const allTracks = [nextSession, ...nextSession.layers];
  return {
    bpm: nextSession.bpm,
    bars: nextSession.bars,
    meter: structuredClone(nextSession.meter),
    swing: nextSession.swing ? structuredClone(nextSession.swing) : undefined,
    loop: nextSession.loop ? structuredClone(nextSession.loop) : undefined,
    drums: structuredClone(nextSession.drums),
    drumPatterns: nextSession.drumPatterns ? structuredClone(nextSession.drumPatterns) : undefined,
    tracks: allTracks.map((tr) => ({
      notes: structuredClone(tr.notes[0]),
      patterns: tr.patterns ? structuredClone(tr.patterns) : undefined,
      clip: tr.clip,
      offset: tr.offset,
      repeats: tr.repeats,
      notesName: tr.notesName,
    })),
  };
}
