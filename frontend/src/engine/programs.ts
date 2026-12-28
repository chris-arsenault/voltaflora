// Compiles every part of a session. The editor does this before publishing a graph so the audio
// thread only has to load the result. Offline renders compile in place.

import { signature } from "../audio/updates";
import { validate } from "../modules/modules";
import { canSplitConsole, consoleTrack, mainInstrumentTrack } from "./consoleSplit";
import { compileTracedPatch } from "./dsp/compiler";
import { collectReferencedExternals, getTracedRegistry } from "./dsp/partSignals";
import type { CompiledProgramTape } from "./dsp/types";
import type { DrumRow, Patch, Session } from "./model";
import { buildInsertPatch } from "./returns";

export interface PartProgram {
  /** Identifies the structure the program was compiled from, ignoring live controls. */
  readonly signature: string;
  readonly tape: CompiledProgramTape;
}

/** Programs by place in the session: `inst0`, `bus`, `pad3`, `insert2`. */
export type SessionPrograms = Readonly<Record<string, PartProgram>>;

export function laneCount(track: Session): number {
  return Math.max(track.settings.voices, track.chord?.length || 1) * track.settings.unison;
}

/** A drum pad or bus patch, dressed as a track that follows the session's clock. */
export function kitTrack(patch: Patch, g: Session): Session {
  const { drums, bpm, bars, meter, swing } = g;
  return {
    ...patch,
    notes: [[], []],
    clip: true,
    drums,
    bpm,
    bars,
    meter,
    swing,
  } as unknown as Session;
}

function compilePart(track: Session, sr: number, partTag: string): CompiledProgramTape {
  validate(track);
  return compileTracedPatch(track, {
    sr,
    activeLanes: laneCount(track),
    partTag,
    allowSpeaker: true,
    registry: getTracedRegistry(),
    externalInputs: collectReferencedExternals(track),
  });
}

function compileInsert(row: DrumRow, sr: number): CompiledProgramTape {
  return compileTracedPatch(buildInsertPatch(row.insert).graph, {
    sr,
    activeLanes: 1,
    partTag: "insert",
    allowSpeaker: false,
    registry: getTracedRegistry(),
  });
}

/** Compiles the parts of `g` whose structure differs from `previous` and reuses the rest. */
export function compileSession(
  g: Session,
  sr: number,
  previous: SessionPrograms = {}
): SessionPrograms {
  const programs: Record<string, PartProgram> = {};
  const add = (place: string, key: string, compile: () => CompiledProgramTape) => {
    const prior = previous[place];
    programs[place] = prior?.signature === key ? prior : { signature: key, tape: compile() };
  };
  const addTrack = (place: string, track: Session) =>
    add(place, signature(track), () => compilePart(track, sr, place));

  if (canSplitConsole(g)) {
    addTrack("inst0", mainInstrumentTrack(g));
    addTrack("console", consoleTrack(g));
  } else {
    addTrack("inst0", g);
  }
  g.layers.forEach((track, i) => addTrack(`inst${i + 1}`, track));
  if (g.kit) addTrack("bus", kitTrack(g.kit.bus, g));
  g.drums.forEach((row, i) => {
    const pad = g.kit?.pads[i];
    if (pad) addTrack(`pad${i}`, kitTrack(pad.patch, g));
    if (row.insert?.length) {
      const key = JSON.stringify(row.insert.map(({ p: _p, ...n }: { p?: unknown }) => n));
      add(`insert${i}`, key, () => compileInsert(row, sr));
    }
  });
  return programs;
}
