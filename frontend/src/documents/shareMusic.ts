import type { DrumRow, Lane, Note } from "../engine/model";
import { DRUM_DIVISIONS, INSERT_EFFECTS, SWING_FEELS } from "./shareRegistry";
import { ByteReader, ByteWriter } from "./shareStream";
import { readEffectChain, writeEffectChain } from "./shareEdges";
import {
  readNoteList,
  readNotesPiece,
  readTimeHeader,
  writeNoteList,
  writeNotesPiece,
  writeTimeHeader,
} from "./shareNotes";

export { readNotesPiece, readTimeHeader, writeNotesPiece, writeTimeHeader };

const LANE_SHAPES = ["Smooth", "Linear", "Step"] as const;

function canBitmask16(hits: number[]): boolean {
  for (let i = 0; i < hits.length; i++) {
    const t = hits[i];
    if (t < 0 || t >= 96 || t % 6 !== 0) return false;
    if (i > 0 && t <= hits[i - 1]) return false;
  }
  return true;
}

const STEP_LOCK_WRITERS: Array<[string, (w: ByteWriter, v: number) => void]> = [
  ["vel", (w, v) => w.norm16(v)],
  ["chance", (w, v) => w.range16(v, 0, 100)],
  ["repeat", (w, v) => w.u8(v)],
  ["shift", (w, v) => w.i16(Math.round(v * 10))],
  ["pitch", (w, v) => w.u8(v)],
  ["sound", (w, v) => w.u8(v)],
];

const STEP_LOCK_READERS: Array<[string, (r: ByteReader) => number]> = [
  ["vel", (r) => r.norm16()],
  ["chance", (r) => Math.round(r.range16(0, 100))],
  ["repeat", (r) => r.u8()],
  ["shift", (r) => r.i16() / 10],
  ["pitch", (r) => r.u8()],
  ["sound", (r) => r.u8()],
];

function writeStepLock(w: ByteWriter, step: Record<string, number>): void {
  let mask = 0;
  for (let i = 0; i < STEP_LOCK_WRITERS.length; i++) {
    if (step[STEP_LOCK_WRITERS[i][0]] !== undefined) mask |= 1 << i;
  }
  w.u8(mask);
  for (let i = 0; i < STEP_LOCK_WRITERS.length; i++) {
    if (mask & (1 << i)) STEP_LOCK_WRITERS[i][1](w, step[STEP_LOCK_WRITERS[i][0]]);
  }
}

function readStepLock(r: ByteReader): Record<string, number> {
  const mask = r.u8();
  const step: Record<string, number> = {};
  for (let i = 0; i < STEP_LOCK_READERS.length; i++) {
    if (mask & (1 << i)) step[STEP_LOCK_READERS[i][0]] = STEP_LOCK_READERS[i][1](r);
  }
  return step;
}

function writeDrumCell(
  w: ByteWriter,
  hits: number[],
  steps: Record<string, Record<string, number>> | undefined
): void {
  const stepEntries = Object.entries(steps ?? {}).filter(([, s]) => Object.keys(s).length > 0);
  const useMask = canBitmask16(hits);
  w.u8(Number(useMask) | (Number(steps !== undefined) * 2));
  if (useMask) {
    let mask = 0;
    for (const t of hits) mask |= 1 << (t / 6);
    w.u16(mask);
  } else {
    w.varint(hits.length);
    for (const t of hits) w.varint(t);
  }
  if (steps !== undefined) {
    w.varint(stepEntries.length);
    for (const [tick, lock] of stepEntries) {
      w.varint(Number(tick));
      writeStepLock(w, lock);
    }
  }
}

function readDrumCell(r: ByteReader): {
  hits: number[];
  steps?: Record<string, Record<string, number>>;
} {
  const flags = r.u8();
  const hits: number[] = [];
  if (flags & 1) {
    const mask = r.u16();
    for (let s = 0; s < 16; s++) {
      if (mask & (1 << s)) hits.push(s * 6);
    }
  } else {
    const count = r.varint();
    if (count > 2048) throw Error("Too many drum hits");
    for (let i = 0; i < count; i++) hits.push(r.varint());
  }
  if ((flags & 2) === 0) return { hits };
  const sCount = r.varint();
  if (sCount > 2048) throw Error("Too many drum step locks");
  const steps: Record<string, Record<string, number>> = {};
  for (let i = 0; i < sCount; i++) {
    const tick = r.varint();
    steps[String(tick)] = readStepLock(r);
  }
  return { hits, steps };
}

const DRUM_ROW_SCALARS: Array<
  [string, (w: ByteWriter, v: unknown) => void, (r: ByteReader) => unknown]
> = [
  ["level", (w, v) => w.norm16(v as number), (r) => r.norm16()],
  ["send", (w, v) => w.norm16(v as number), (r) => r.norm16()],
  ["pitch", (w, v) => w.u8(v as number), (r) => r.u8()],
  ["bars", (w, v) => w.u8(v as number), (r) => r.u8()],
  ["muted", (w, v) => w.bool(Boolean(v)), (r) => r.bool()],
  ["solo", (w, v) => w.bool(Boolean(v)), (r) => r.bool()],
];

function writeDrumInsert(
  w: ByteWriter,
  chain: Array<{ t: string; p: Record<string, number>; uid?: string }>
): void {
  for (const item of chain) {
    if (!INSERT_EFFECTS.includes(item.t as (typeof INSERT_EFFECTS)[number])) {
      throw Error("Unknown drum insert effect");
    }
  }
  writeEffectChain(w, chain);
}

function writeDrumRowMeta(w: ByteWriter, row: DrumRow): void {
  w.u8(row.sound);
  w.enumOrStr(DRUM_DIVISIONS, row.division);
  writeDrumCell(w, row.hits, row.steps);
  let mask = 0;
  for (let i = 0; i < DRUM_ROW_SCALARS.length; i++) {
    if (row[DRUM_ROW_SCALARS[i][0]] !== undefined) mask |= 1 << i;
  }
  const hasInsert = Array.isArray(row.insert);
  const hasTail = row.target !== undefined || row.span !== undefined || row.seed !== undefined;
  mask |= (Number(hasInsert) * 64) | (Number(hasTail) * 128);
  w.u8(mask);
  for (let i = 0; i < DRUM_ROW_SCALARS.length; i++) {
    if (mask & (1 << i)) DRUM_ROW_SCALARS[i][1](w, row[DRUM_ROW_SCALARS[i][0]]);
  }
  if (hasInsert) writeDrumInsert(w, row.insert);
  if (hasTail) w.value({ target: row.target, span: row.span, seed: row.seed });
}

function readDrumRowMeta(r: ByteReader): DrumRow {
  const sound = r.u8();
  const division = r.enumOrStr(DRUM_DIVISIONS);
  const cell = readDrumCell(r);
  const row: DrumRow = { sound, division, ...cell };
  const mask = r.u8();
  for (let i = 0; i < DRUM_ROW_SCALARS.length; i++) {
    if (mask & (1 << i)) row[DRUM_ROW_SCALARS[i][0]] = DRUM_ROW_SCALARS[i][2](r);
  }
  if (mask & 64) row.insert = readEffectChain(r);
  if (mask & 128) {
    const extra = r.value() as Record<string, unknown>;
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined) row[k] = v;
    }
  }
  return row;
}

export function writeDrumsPiece(w: ByteWriter, piece: Record<string, unknown>): void {
  const dp = piece.drumPatterns as
    | {
        order: number[];
        bank: Record<
          string,
          Array<{ hits: number[]; steps?: Record<string, Record<string, number>> }>
        >;
      }
    | undefined;
  w.u8(Number(piece.drumsName !== undefined) | (Number(Boolean(dp)) * 2));
  if (piece.drumsName !== undefined) w.str(piece.drumsName as string);
  const rows = piece.drums as DrumRow[];
  w.varint(rows.length);
  for (const row of rows) writeDrumRowMeta(w, row);
  if (dp) {
    w.varint(dp.order.length);
    for (const barNum of dp.order) w.u8(barNum);
    const entries = Object.entries(dp.bank);
    w.varint(entries.length);
    for (const [k, cells] of entries) {
      w.u8(Number(k));
      w.varint(cells.length);
      for (const cell of cells) writeDrumCell(w, cell.hits, cell.steps);
    }
  }
}

export function readDrumsPiece(r: ByteReader): Record<string, unknown> {
  const flags = r.u8();
  const out: Record<string, unknown> = {};
  if (flags & 1) out.drumsName = r.str(96);
  const rowCount = r.varint();
  if (rowCount > 32) throw Error("Too many drum lanes");
  out.drums = Array.from({ length: rowCount }, () => readDrumRowMeta(r));
  if (flags & 2) {
    const orderLen = r.varint();
    if (orderLen > 16) throw Error("Drum order exceeds 16 bars");
    const order = Array.from({ length: orderLen }, () => r.u8());
    const bankCount = r.varint();
    if (bankCount > 16) throw Error("Drum pattern bank exceeds 16 beats");
    const bank: Record<
      string,
      Array<{ hits: number[]; steps?: Record<string, Record<string, number>> }>
    > = {};
    for (let i = 0; i < bankCount; i++) {
      const k = r.u8();
      const cellCount = r.varint();
      if (cellCount > 32) throw Error("Beat lane count exceeds 32");
      bank[String(k)] = Array.from({ length: cellCount }, () => {
        const cell = readDrumCell(r);
        return { hits: cell.hits, steps: cell.steps ?? {} };
      });
    }
    out.drumPatterns = { order, bank };
  }
  return out;
}

export function writeStandaloneLanes(w: ByteWriter, lanes: Lane[]): void {
  w.varint(lanes.length);
  for (const l of lanes) {
    w.str(l.dest);
    const shapeIdx = Math.max(0, LANE_SHAPES.indexOf(l.shape as (typeof LANE_SHAPES)[number]));
    const hasMotion = l.motion !== undefined;
    w.u8(Number(Boolean(l.on)) | (shapeIdx << 1) | (Number(hasMotion) * 8));
    w.curvePoints(l.points, 8);
    if (hasMotion) w.value(l.motion);
  }
}

export function readStandaloneLanes(r: ByteReader): Lane[] {
  const count = r.varint();
  if (count > 128) throw Error("Too many stored loop lanes");
  const out: Lane[] = [];
  for (let i = 0; i < count; i++) {
    const dest = r.str(128);
    const flags = r.u8();
    const lane: Lane = {
      dest,
      on: (flags & 1) === 1,
      shape: LANE_SHAPES[(flags >>> 1) & 3] ?? "Smooth",
      points: r.curvePoints(8),
    };
    if (flags & 8) lane.motion = r.value();
    out.push(lane);
  }
  return out;
}

export function writeStoredLoops(
  w: ByteWriter,
  loops: Array<{ notes: Note[]; lanes: Lane[] }>
): void {
  w.varint(loops.length);
  for (const item of loops) {
    writeNoteList(w, item.notes);
    writeStandaloneLanes(w, item.lanes ?? []);
  }
}

export function readStoredLoops(r: ByteReader): Array<{ notes: Note[]; lanes: Lane[] }> {
  const count = r.varint();
  if (count > 64) throw Error("Too many stored scratchpad loops");
  const loops: Array<{ notes: Note[]; lanes: Lane[] }> = [];
  for (let i = 0; i < count; i++) {
    loops.push({ notes: readNoteList(r), lanes: readStandaloneLanes(r) });
  }
  return loops;
}

function readExtraNoteTracks(r: ByteReader): Array<Record<string, unknown>> {
  const count = r.u8();
  if (count < 1 || count > 3) throw Error("Invalid instrument track count");
  return Array.from({ length: count }, () => readNotesPiece(r));
}

export function writeSketchPiece(w: ByteWriter, sketch: Record<string, unknown>): void {
  writeTimeHeader(w, sketch.bars as number, sketch.meter as number[]);
  w.varint(Math.round((sketch.bpm as number) * 100));
  const swing = sketch.swing as { feel: string; amount: number } | undefined;
  const loop = sketch.loop as [number, number] | undefined;
  const loops = sketch.loops as Array<{ notes: Note[]; lanes: Lane[] }> | undefined;
  const tracks = sketch.tracks as Array<Record<string, unknown>> | undefined;
  const hasTracks = Boolean(tracks?.length);
  const flags =
    Number(sketch.sketchName !== undefined) |
    (Number(swing !== undefined) * 2) |
    (Number(loop !== undefined) * 4) |
    (Number(loops !== undefined) * 8) |
    (Number(hasTracks) * 16);
  w.u8(flags);
  if (sketch.sketchName !== undefined) w.str(sketch.sketchName as string);
  if (swing) {
    w.enumOrStr(SWING_FEELS, swing.feel);
    w.range16(swing.amount, 0, 100);
  }
  if (loop) {
    w.u8(loop[0]);
    w.u8(loop[1]);
  }
  writeNotesPiece(w, sketch.notes as Record<string, unknown>);
  writeDrumsPiece(w, sketch.drums as Record<string, unknown>);
  writeNoteList(w, (sketch.scratch as Note[] | undefined) ?? []);
  if (loops) writeStoredLoops(w, loops);
  if (hasTracks) {
    w.u8(tracks!.length);
    for (const tr of tracks!) writeNotesPiece(w, tr);
  }
}

export function readSketchPiece(r: ByteReader): Record<string, unknown> {
  const { bars, meter } = readTimeHeader(r);
  const bpm = r.varint() / 100;
  const flags = r.u8();
  const out: Record<string, unknown> = { bars, meter, bpm };
  if (flags & 1) out.sketchName = r.str(96);
  if (flags & 2) {
    const feel = r.enumOrStr(SWING_FEELS);
    const amount = Math.round(r.range16(0, 100) * 100) / 100;
    out.swing = { feel, amount };
  }
  if (flags & 4) out.loop = [r.u8(), r.u8()];
  out.notes = readNotesPiece(r);
  out.drums = readDrumsPiece(r);
  out.scratch = readNoteList(r);
  if (flags & 8) out.loops = readStoredLoops(r);
  if (flags & 16) out.tracks = readExtraNoteTracks(r);
  return out;
}
