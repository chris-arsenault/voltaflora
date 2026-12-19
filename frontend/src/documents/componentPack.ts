import type { Lane, ModuleNode, Note, Patch } from "../engine/model";
import { FIXED_TYPES } from "../library/instrumentRack";
import { padPatch } from "../library/kit";
import { readModuleNode, writeModuleNode } from "./shareNode";
import { readStoredLoops, readTimeHeader, writeStoredLoops, writeTimeHeader } from "./shareMusic";
import { readNoteList, writeNoteList } from "./shareNotes";
import { DOCUMENT_KINDS, SWING_FEELS, type ShareDocumentKind } from "./shareRegistry";
import { ByteReader, ByteWriter } from "./shareStream";

export const COMPOSITE_MAGIC = 0x43; // 'C'
export const COMPOSITE_VERSION = 1;

const INLINE_PAD_OUTS = ["Out", "Stereo", "Pair", "Wet"] as const;
const INLINE_EXPR_PORTS = ["Pitch", "Velocity", "Trigger", "Gate"] as const;

export function writeCompositeHeader(w: ByteWriter, kind: ShareDocumentKind): void {
  w.u8(COMPOSITE_MAGIC);
  w.u8(COMPOSITE_VERSION);
  w.u8(DOCUMENT_KINDS.indexOf(kind));
}

export function readCompositeHeader(r: ByteReader, expectedKind: ShareDocumentKind): void {
  if (r.u8() !== COMPOSITE_MAGIC) throw Error("Invalid composite component magic");
  const ver = r.u8();
  if (ver !== COMPOSITE_VERSION) throw Error("Unsupported composite version " + ver);
  const kind = DOCUMENT_KINDS[r.u8()];
  if (kind !== expectedKind) throw Error("Composite kind mismatch: expected " + expectedKind);
}

export interface SketchCompositeHeader {
  bars: number;
  meter: [number, number];
  bpm: number;
  trackNames: string[];
  drumsName?: string;
  swing?: { feel: string; amount: number };
  loop?: [number, number];
  scratch: Note[];
  loops?: Array<{ notes: Note[]; lanes: Lane[] }>;
}

export function encodeSketchComposite(data: SketchCompositeHeader): Uint8Array {
  const w = new ByteWriter();
  writeCompositeHeader(w, "sketch");
  writeTimeHeader(w, data.bars, data.meter);
  w.varint(Math.round(data.bpm * 100));
  const hasSwing = data.swing !== undefined;
  const hasLoop = data.loop !== undefined;
  const hasLoops = data.loops !== undefined;
  const hasDrumsName = data.drumsName !== undefined;
  w.u8(
    Number(hasSwing) | (Number(hasLoop) * 2) | (Number(hasLoops) * 4) | (Number(hasDrumsName) * 8)
  );
  w.u8(data.trackNames.length);
  for (const name of data.trackNames) w.str(name);
  if (hasDrumsName) w.str(data.drumsName!);
  if (hasSwing) {
    w.enumOrStr(SWING_FEELS, data.swing!.feel);
    w.range16(data.swing!.amount, 0, 100);
  }
  if (hasLoop) {
    w.u8(data.loop![0]);
    w.u8(data.loop![1]);
  }
  writeNoteList(w, data.scratch);
  if (hasLoops) writeStoredLoops(w, data.loops!);
  return w.finish();
}

export function decodeSketchComposite(bytes: Uint8Array): SketchCompositeHeader {
  const r = new ByteReader(bytes);
  readCompositeHeader(r, "sketch");
  const { bars, meter } = readTimeHeader(r);
  const bpm = r.varint() / 100;
  const flags = r.u8();
  const trackCount = r.u8();
  if (trackCount < 1 || trackCount > 4) throw Error("Invalid sequence track count");
  const trackNames = Array.from({ length: trackCount }, () => r.str(96));
  const drumsName = flags & 8 ? r.str(96) : undefined;
  let swing: { feel: string; amount: number } | undefined;
  if (flags & 1) {
    const feel = r.enumOrStr(SWING_FEELS);
    const amount = Math.round(r.range16(0, 100) * 100) / 100;
    swing = { feel, amount };
  }
  const loop: [number, number] | undefined = flags & 2 ? [r.u8(), r.u8()] : undefined;
  const scratch = readNoteList(r);
  const loops = flags & 4 ? readStoredLoops(r) : undefined;
  if (!r.done) throw Error("Trailing bytes in sketch composite");
  return { bars, meter, bpm, trackNames, drumsName, swing, loop, scratch, loops };
}

export interface InlineSinglePad {
  mode: 1;
  exprMask: number;
  outPort: string;
  node: ModuleNode;
}

export type PadStorageDescriptor = { mode: 0 } | InlineSinglePad | { mode: 2 };

export interface KitPadHeader {
  name: string;
  level: number;
  pan: number;
  gate: number;
  choke: number;
  storage: PadStorageDescriptor;
}

export interface KitCompositeHeader {
  hasBusFx: boolean;
  busName: string;
  pads: KitPadHeader[];
}

function isDefaultPadAllocation(settings: Record<string, unknown> | undefined): boolean {
  const voices = (settings?.voices as number | undefined) ?? 2;
  const unison = (settings?.unison as number | undefined) ?? 1;
  return voices === 2 && unison === 1;
}

function arrayLen(list: unknown[] | undefined): number {
  return list ? list.length : 0;
}

function hasPadModOrAutomation(patch: Patch): boolean {
  if (arrayLen(patch.mods) > 0 || arrayLen(patch.groups) > 0 || arrayLen(patch.variations) > 0) {
    return true;
  }
  const lanes = patch.lanes;
  return Boolean(lanes && (arrayLen(lanes[0]) > 0 || arrayLen(lanes[1]) > 0));
}

function hasExtraPatchState(patch: Patch): boolean {
  return !isDefaultPadAllocation(patch.settings) || hasPadModOrAutomation(patch);
}

function isBuiltInConsoleWire(src: string, dst: string): boolean {
  const sOwner = src.split(".")[0];
  const dOwner = dst.split(".")[0];
  return FIXED_TYPES.has(sOwner) && FIXED_TYPES.has(dOwner);
}

function inspectSingleNodeWires(
  patch: Patch,
  nodeId: string
): { exprMask: number; outPort: string } | null {
  let exprMask = 0;
  let outPort = "";
  for (const [src, dst] of patch.wires ?? []) {
    if (isBuiltInConsoleWire(src, dst)) continue;
    if (dst === "strips.Main" || dst === "instout.In") {
      if (outPort || !src.startsWith(nodeId + ".")) return null;
      outPort = src.slice(nodeId.length + 1);
      continue;
    }
    const exprIdx = INLINE_EXPR_PORTS.findIndex(
      (p) => src === "note." + p && dst === nodeId + "." + p
    );
    if (exprIdx < 0) return null;
    exprMask |= 1 << exprIdx;
  }
  return outPort ? { exprMask, outPort } : null;
}

export function classifyPadPatch(patch: Patch): PadStorageDescriptor {
  const userNodes = (patch.nodes ?? []).filter((n) => !FIXED_TYPES.has(n.t));
  if (hasExtraPatchState(patch)) return { mode: 2 };
  if (userNodes.length === 0) {
    const nonConsole = (patch.wires ?? []).filter(([s, d]) => !isBuiltInConsoleWire(s, d));
    return nonConsole.length === 0 ? { mode: 0 } : { mode: 2 };
  }
  if (userNodes.length > 1) return { mode: 2 };
  const single = userNodes[0];
  const wiring = inspectSingleNodeWires(patch, single.id);
  if (!wiring) return { mode: 2 };
  return { mode: 1, exprMask: wiring.exprMask, outPort: wiring.outPort, node: single };
}

export function rebuildInlinePadPatch(name: string, desc: PadStorageDescriptor): Patch {
  if (desc.mode === 0) {
    const empty = padPatch("empty");
    empty.name = empty.label = name;
    return empty;
  }
  if (desc.mode !== 1) throw Error("External pad requires child patch");
  const p = padPatch("empty");
  p.name = p.label = name;
  const node = structuredClone(desc.node);
  p.nodes.push(node);
  for (let i = 0; i < INLINE_EXPR_PORTS.length; i++) {
    if (desc.exprMask & (1 << i)) {
      const port = INLINE_EXPR_PORTS[i];
      p.wires.push(["note." + port, node.id + "." + port]);
    }
  }
  p.wires.push([node.id + "." + desc.outPort, "strips.Main"]);
  return p;
}

export function encodeKitComposite(data: KitCompositeHeader): Uint8Array {
  const w = new ByteWriter();
  writeCompositeHeader(w, "kit");
  w.varint(data.pads.length);
  w.bool(data.hasBusFx);
  w.str(data.busName);
  for (const pad of data.pads) {
    w.str(pad.name);
    w.range16(pad.level, 0, 2);
    w.signed16(pad.pan);
    w.varint(Math.round(pad.gate * 10));
    w.u8(pad.choke);
    w.u8(pad.storage.mode);
    if (pad.storage.mode === 1) {
      w.u8(pad.storage.exprMask);
      w.enumOrStr(INLINE_PAD_OUTS, pad.storage.outPort);
      writeModuleNode(w, pad.storage.node);
    }
  }
  return w.finish();
}

function decodePadStorage(r: ByteReader): PadStorageDescriptor {
  const mode = r.u8();
  if (mode === 0) return { mode: 0 };
  if (mode === 2) return { mode: 2 };
  if (mode === 1) {
    const exprMask = r.u8();
    const outPort = r.enumOrStr(INLINE_PAD_OUTS);
    const node = readModuleNode(r);
    return { mode: 1, exprMask, outPort, node };
  }
  throw Error("Unknown pad storage mode " + mode);
}

export function decodeKitComposite(bytes: Uint8Array): KitCompositeHeader {
  const r = new ByteReader(bytes);
  readCompositeHeader(r, "kit");
  const padCount = r.varint();
  if (padCount < 1 || padCount > 32) throw Error("Invalid kit pad count");
  const hasBusFx = r.bool();
  const busName = r.str(96);
  const pads: KitPadHeader[] = [];
  for (let i = 0; i < padCount; i++) {
    const name = r.str(96);
    const level = r.range16(0, 2);
    const pan = r.signed16();
    const gate = r.varint() / 10;
    const choke = r.u8();
    const storage = decodePadStorage(r);
    pads.push({ name, level, pan, gate, choke, storage });
  }
  if (!r.done) throw Error("Trailing bytes in kit composite");
  return { hasBusFx, busName, pads };
}
