import type { Patch } from "../engine/model";
import { labels } from "./documents";
import {
  assertNoEmbeddedPcm,
  DOCUMENT_KINDS,
  SHARE_HASH_PREFIX,
  SHARE_MAGIC,
  SHARE_VERSION,
  type ShareDocumentKind,
} from "./shareRegistry";
import {
  ByteReader,
  ByteWriter,
  deflateBytes,
  fromBase64Url,
  inflateBytes,
  toBase64Url,
} from "./shareStream";
import { readKit, readPatch, writeKit, writePatch } from "./shareRack";
import {
  readDrumsPiece,
  readNotesPiece,
  readSketchPiece,
  readTimeHeader,
  writeDrumsPiece,
  writeNotesPiece,
  writeSketchPiece,
  writeTimeHeader,
} from "./shareMusic";

function assertValidHeader(doc: Record<string, unknown>): ShareDocumentKind {
  if (
    doc.voltaflora !== 1 ||
    typeof doc.kind !== "string" ||
    !Object.hasOwn(labels, doc.kind) ||
    typeof doc.name !== "string" ||
    !doc.name.trim()
  ) {
    throw Error("Invalid Voltaflora document");
  }
  return doc.kind as ShareDocumentKind;
}

interface ExtraInstrumentRecord {
  patch: Patch;
  bank?: string;
  alternate?: Patch;
}

function writeExtraInstruments(w: ByteWriter, list: ExtraInstrumentRecord[]): void {
  w.u8(list.length);
  for (const item of list) {
    const bankB = item.bank === "B";
    const hasAlt = Boolean(item.alternate);
    w.u8((bankB ? 1 : 0) | (hasAlt ? 2 : 0));
    writePatch(w, item.patch);
    if (hasAlt) writePatch(w, item.alternate!);
  }
}

function readExtraInstruments(r: ByteReader): ExtraInstrumentRecord[] {
  const count = r.u8();
  if (count < 1 || count > 3) throw Error("Invalid extra instrument count");
  const out: ExtraInstrumentRecord[] = [];
  for (let i = 0; i < count; i++) {
    const flags = r.u8();
    const entry: ExtraInstrumentRecord = { patch: readPatch(r) };
    if (flags & 1) entry.bank = "B";
    if (flags & 2) entry.alternate = readPatch(r);
    out.push(entry);
  }
  return out;
}

function writeProjectBody(w: ByteWriter, doc: Record<string, unknown>): void {
  const hasKit = Boolean(doc.kit);
  const hasAlt = Boolean(doc.alternate);
  const bankB = doc.bank === "B";
  const extraInsts = doc.instruments as ExtraInstrumentRecord[] | undefined;
  const hasInsts = Boolean(extraInsts?.length);
  w.u8((bankB ? 1 : 0) | (hasKit ? 2 : 0) | (hasAlt ? 4 : 0) | (hasInsts ? 8 : 0));
  w.norm16((doc.volume as number) ?? 0.64);
  writePatch(w, doc.patch as Patch);
  if (hasAlt) writePatch(w, doc.alternate as Patch);
  if (hasInsts) writeExtraInstruments(w, extraInsts!);
  writeSketchPiece(w, doc.sketch as Record<string, unknown>);
  if (hasKit) writeKit(w, doc.kit as Record<string, unknown>);
}

function readProjectBody(r: ByteReader, doc: Record<string, unknown>): void {
  const flags = r.u8();
  doc.bank = flags & 1 ? "B" : "A";
  doc.volume = r.norm16();
  doc.patch = readPatch(r);
  if (flags & 4) doc.alternate = readPatch(r);
  if (flags & 8) doc.instruments = readExtraInstruments(r);
  doc.sketch = readSketchPiece(r);
  if (flags & 2) doc.kit = readKit(r);
}

const BODY_WRITERS: Record<
  ShareDocumentKind,
  (w: ByteWriter, doc: Record<string, unknown>) => void
> = {
  project: writeProjectBody,
  patch: (w, doc) => writePatch(w, doc.patch as Patch),
  kit: (w, doc) => writeKit(w, doc.kit as Record<string, unknown>),
  sketch: (w, doc) => writeSketchPiece(w, doc.sketch as Record<string, unknown>),
  notes: (w, doc) => {
    writeTimeHeader(w, doc.bars as number, doc.meter as number[]);
    writeNotesPiece(w, doc.notes as Record<string, unknown>);
  },
  drums: (w, doc) => {
    writeTimeHeader(w, doc.bars as number, doc.meter as number[]);
    writeDrumsPiece(w, doc.drums as Record<string, unknown>);
  },
  fx: (w, doc) => writePatch(w, doc.fx as Patch),
};

const BODY_READERS: Record<
  ShareDocumentKind,
  (r: ByteReader, doc: Record<string, unknown>) => void
> = {
  project: readProjectBody,
  patch: (r, doc) => {
    doc.patch = readPatch(r);
  },
  kit: (r, doc) => {
    doc.kit = readKit(r);
  },
  sketch: (r, doc) => {
    doc.sketch = readSketchPiece(r);
  },
  notes: (r, doc) => {
    Object.assign(doc, readTimeHeader(r));
    doc.notes = readNotesPiece(r);
  },
  drums: (r, doc) => {
    Object.assign(doc, readTimeHeader(r));
    doc.drums = readDrumsPiece(r);
  },
  fx: (r, doc) => {
    doc.fx = readPatch(r);
  },
};

export function encodeShareBytes(doc: Record<string, unknown>): Uint8Array {
  const kind = assertValidHeader(doc);
  assertNoEmbeddedPcm(doc);
  const w = new ByteWriter();
  w.u8(SHARE_MAGIC);
  w.u8(SHARE_VERSION);
  w.u8(DOCUMENT_KINDS.indexOf(kind));
  w.str(doc.name as string);
  BODY_WRITERS[kind](w, doc);
  return w.finish();
}

export function decodeShareBytes(bytes: Uint8Array): Record<string, unknown> {
  const r = new ByteReader(bytes);
  if (r.u8() !== SHARE_MAGIC) throw Error("Unrecognized Voltaflora share link");
  const version = r.u8();
  if (version !== SHARE_VERSION) throw Error("Unsupported share link version " + version);
  const kind = DOCUMENT_KINDS[r.u8()];
  if (!kind) throw Error("Unknown document type in share link");
  const name = r.str(96);
  if (!name.trim()) throw Error("Missing document name in share link");
  const doc: Record<string, unknown> = { voltaflora: 1, kind, name };
  BODY_READERS[kind](r, doc);
  if (!r.done) throw Error("Unexpected trailing bytes in share link");
  return doc;
}

export function isShareHash(hash: string): boolean {
  return hash.startsWith(SHARE_HASH_PREFIX) && hash.length > SHARE_HASH_PREFIX.length;
}

export async function encodeShareHash(doc: Record<string, unknown>): Promise<string> {
  const raw = encodeShareBytes(doc);
  const compressed = await deflateBytes(raw);
  return SHARE_HASH_PREFIX + toBase64Url(compressed);
}

export async function encodeShareUrl(
  doc: Record<string, unknown>,
  baseHref: string
): Promise<string> {
  const hash = await encodeShareHash(doc);
  const hashIdx = baseHref.indexOf("#");
  const cleanBase = hashIdx >= 0 ? baseHref.slice(0, hashIdx) : baseHref;
  return cleanBase + hash;
}

export async function decodeShareHash(hash: string): Promise<Record<string, unknown>> {
  const normalized = hash.startsWith("#") ? hash : "#" + hash;
  if (!isShareHash(normalized)) throw Error("Not a Voltaflora share link");
  const payload = normalized.slice(SHARE_HASH_PREFIX.length);
  const compressed = fromBase64Url(payload);
  const raw = await inflateBytes(compressed);
  return decodeShareBytes(raw);
}
