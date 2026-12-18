import type { Note } from "../engine/model";
import { identity } from "../sequencing/music";
import { ByteReader, ByteWriter, QUANT_STEPS } from "./shareStream";

const METER_UNITS = [2, 4, 8, 16] as const;
const NOTE_MARKS = ["slur", "tie", "accent", "staccato"] as const;
const NOTE_CONT_KEYS = [
  "pressure",
  "pressureEnd",
  "timbre",
  "timbreEnd",
  "bend",
  "gate",
  "strength",
  "voice",
] as const;
const NOTE_STR_KEYS = ["id", "to", "dynamic"] as const;
const TICKS_PER_SIXTEENTH = 240;

export function writeTimeHeader(w: ByteWriter, bars: number, meter: number[]): void {
  w.u8(bars);
  const unitIdx = Math.max(0, METER_UNITS.indexOf(meter[1] as (typeof METER_UNITS)[number]));
  w.u8(((meter[0] - 1) << 2) | unitIdx);
}

export function readTimeHeader(r: ByteReader): { bars: number; meter: [number, number] } {
  const bars = r.u8();
  const packed = r.u8();
  const beats = (packed >>> 2) + 1;
  const unit = METER_UNITS[packed & 3] ?? 4;
  return { bars, meter: [beats, unit] };
}

function collectLinkedNoteIds(lists: Note[][]): Set<string> {
  const linked = new Set<string>();
  for (const list of lists) {
    for (const note of list) {
      const to = note[4]?.to;
      if (typeof to === "string" && to.length > 0) linked.add(to);
    }
  }
  return linked;
}

function cleanNoteMeta(
  raw: Record<string, unknown> | undefined,
  linked: Set<string>
): Record<string, unknown> | null {
  if (!raw) return null;
  const meta: Record<string, unknown> = { ...raw };
  if (typeof meta.id === "string" && !linked.has(meta.id) && !meta.to) {
    delete meta.id;
  }
  return Object.keys(meta).length > 0 ? meta : null;
}

function writeSlides(w: ByteWriter, slides: Array<[number, number]>): void {
  w.varint(slides.length);
  const xs = slides.map(([u]) => Math.max(1, Math.min(QUANT_STEPS, Math.round(u * QUANT_STEPS))));
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] <= xs[i - 1]) xs[i] = Math.min(QUANT_STEPS, xs[i - 1] + 1);
  }
  for (let i = xs.length - 2; i >= 0; i--) {
    if (xs[i] >= xs[i + 1]) xs[i] = Math.max(1, xs[i + 1] - 1);
  }
  for (let i = 0; i < slides.length; i++) {
    w.u16(xs[i]);
    w.i16(Math.round(Math.max(-127, Math.min(127, slides[i][1])) * 100));
  }
}

function readSlides(r: ByteReader): Array<[number, number]> {
  const len = r.varint();
  if (len < 1 || len > 128) throw Error("Invalid slide pin count");
  const out: Array<[number, number]> = [];
  for (let i = 0; i < len; i++) {
    const u = r.norm16();
    const semi = r.i16() / 100;
    out.push([u, semi]);
  }
  return out;
}

function maskPresentKeys(obj: Record<string, unknown>, keys: readonly string[]): number {
  let mask = 0;
  for (let i = 0; i < keys.length; i++) {
    if (obj[keys[i]] !== undefined && obj[keys[i]] !== false) mask |= 1 << i;
  }
  return mask;
}

function writeNoteStrings(w: ByteWriter, meta: Record<string, unknown>, strMask: number): void {
  w.u8(strMask);
  for (let i = 0; i < NOTE_STR_KEYS.length; i++) {
    if (strMask & (1 << i)) w.str(meta[NOTE_STR_KEYS[i]] as string);
  }
}

function readNoteStrings(r: ByteReader, meta: Record<string, unknown>): void {
  const strMask = r.u8();
  for (let i = 0; i < NOTE_STR_KEYS.length; i++) {
    if (strMask & (1 << i)) meta[NOTE_STR_KEYS[i]] = r.str(40);
  }
}

function writeNoteCont(w: ByteWriter, meta: Record<string, unknown>, contMask: number): void {
  w.u8(contMask);
  for (let i = 0; i < NOTE_CONT_KEYS.length; i++) {
    if (contMask & (1 << i)) w.signed16((meta[NOTE_CONT_KEYS[i]] as number) / 4);
  }
}

function readNoteCont(r: ByteReader, meta: Record<string, unknown>): void {
  const contMask = r.u8();
  for (let i = 0; i < NOTE_CONT_KEYS.length; i++) {
    if (contMask & (1 << i)) meta[NOTE_CONT_KEYS[i]] = Math.max(-1, Math.min(4, r.signed16() * 4));
  }
}

function writeNoteMeta(w: ByteWriter, meta: Record<string, unknown>): void {
  const markBits = maskPresentKeys(meta, NOTE_MARKS);
  const contMask = maskPresentKeys(meta, NOTE_CONT_KEYS);
  const strMask = maskPresentKeys(meta, NOTE_STR_KEYS);
  const hasSlides = Array.isArray(meta.slides);
  w.u8(
    markBits | (Number(contMask > 0) * 16) | (Number(hasSlides) * 32) | (Number(strMask > 0) * 64)
  );
  if (contMask > 0) writeNoteCont(w, meta, contMask);
  if (hasSlides) writeSlides(w, meta.slides as Array<[number, number]>);
  if (strMask > 0) writeNoteStrings(w, meta, strMask);
}

function readNoteMeta(r: ByteReader): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  const flags = r.u8();
  for (let i = 0; i < NOTE_MARKS.length; i++) {
    if (flags & (1 << i)) meta[NOTE_MARKS[i]] = true;
  }
  if (flags & 16) readNoteCont(r, meta);
  if (flags & 32) meta.slides = readSlides(r);
  if (flags & 64) readNoteStrings(r, meta);
  return meta;
}

function isExactTick(val: number): boolean {
  const ticks = val * TICKS_PER_SIXTEENTH;
  return Math.abs(ticks - Math.round(ticks)) < 1e-7;
}

function writeSingleNote(w: ByteWriter, note: Note, prevTick: number, linked: Set<string>): number {
  const [start, pitch, length, velocity, rawMeta] = note;
  const onGrid =
    isExactTick(start) && isExactTick(length) && Math.round(length * TICKS_PER_SIXTEENTH) >= 1;
  const micro = !Number.isInteger(pitch);
  const customVel = Math.abs(velocity - 0.8) > 1e-7;
  const meta = cleanNoteMeta(rawMeta, linked);
  w.u8(
    Number(!onGrid) | (Number(micro) * 2) | (Number(customVel) * 4) | (Number(Boolean(meta)) * 8)
  );
  let nextTick = prevTick;
  if (onGrid) {
    nextTick = Math.round(start * TICKS_PER_SIXTEENTH);
    w.zigzag(nextTick - prevTick);
    w.varint(Math.round(length * TICKS_PER_SIXTEENTH));
  } else {
    w.f64(start);
    w.f64(length);
  }
  if (micro) w.u16(Math.round(Math.max(0, Math.min(127, pitch)) * 100));
  else w.u8(pitch);
  if (customVel) w.norm16(velocity);
  if (meta) writeNoteMeta(w, meta);
  return nextTick;
}

export function writeNoteList(
  w: ByteWriter,
  notes: Note[],
  linked = collectLinkedNoteIds([notes])
): void {
  w.varint(notes.length);
  let prevTick = 0;
  for (const note of notes) prevTick = writeSingleNote(w, note, prevTick, linked);
}

export function readNoteList(r: ByteReader): Note[] {
  const count = r.varint();
  if (count > 8192) throw Error("Too many notes in pattern");
  const out: Note[] = [];
  let prevTick = 0;
  for (let i = 0; i < count; i++) {
    const flags = r.u8();
    let start: number;
    let length: number;
    if ((flags & 1) === 0) {
      prevTick += r.zigzag();
      start = prevTick / TICKS_PER_SIXTEENTH;
      length = r.varint() / TICKS_PER_SIXTEENTH;
    } else {
      start = r.f64();
      length = r.f64();
    }
    const pitch = flags & 2 ? r.u16() / 100 : r.u8();
    const velocity = flags & 4 ? r.norm16() : 0.8;
    if (flags & 8) out.push([start, pitch, length, velocity, readNoteMeta(r)]);
    else out.push([start, pitch, length, velocity]);
  }
  return out;
}

function writePatternBank(
  w: ByteWriter,
  patterns: { order: number[]; bank: Record<string, Note[]> }
): void {
  w.varint(patterns.order.length);
  for (const barNum of patterns.order) w.u8(barNum);
  const entries = Object.entries(patterns.bank);
  const linked = collectLinkedNoteIds(entries.map(([, ns]) => ns));
  w.varint(entries.length);
  for (const [k, ns] of entries) {
    w.u8(Number(k));
    writeNoteList(w, ns, linked);
  }
}

export function writeNotesPiece(w: ByteWriter, piece: Record<string, unknown>): void {
  const patterns = piece.patterns as { order: number[]; bank: Record<string, Note[]> } | undefined;
  const flags =
    Number(Boolean(piece.clip)) |
    (Number(Boolean(patterns)) * 2) |
    (Number(piece.notesName !== undefined) * 4) |
    (Number(piece.gen !== undefined) * 8) |
    (Number(piece.offset !== undefined) * 16) |
    (Number(piece.repeats !== undefined) * 32);
  w.u8(flags);
  if (piece.notesName !== undefined) w.str(piece.notesName as string);
  if (piece.gen !== undefined) w.value(piece.gen);
  if (piece.offset !== undefined) w.varint(piece.offset as number);
  if (piece.repeats !== undefined) w.varint(piece.repeats as number);
  if (patterns) writePatternBank(w, patterns);
  else writeNoteList(w, (piece.notes as Note[] | undefined) ?? []);
}

export function readNotesPiece(r: ByteReader): Record<string, unknown> {
  const flags = r.u8();
  const out: Record<string, unknown> = { clip: (flags & 1) === 1 };
  if (flags & 4) out.notesName = r.str(96);
  if (flags & 8) out.gen = r.value();
  if (flags & 16) out.offset = r.varint();
  if (flags & 32) out.repeats = r.varint();
  if (flags & 2) {
    const orderLen = r.varint();
    if (orderLen > 16) throw Error("Pattern order exceeds 16 bars");
    const order = Array.from({ length: orderLen }, () => r.u8());
    const bankCount = r.varint();
    if (bankCount > 16) throw Error("Pattern bank exceeds 16 entries");
    const bank: Record<string, Note[]> = {};
    for (let i = 0; i < bankCount; i++) {
      const k = r.u8();
      bank[String(k)] = identity(readNoteList(r));
    }
    out.patterns = { order, bank };
  } else {
    out.notes = readNoteList(r);
  }
  return out;
}
