import type { Lane, Mapping, ModuleNode, Wire } from "../engine/model";
import { types } from "../modules/modules";
import { signature } from "../engine/voices";
import { EXPRESSION_PORTS, INSERT_EFFECTS, MAIN_HELD_PORTS, PAD_PORTS } from "./shareRegistry";
import { ByteReader, ByteWriter, QUANT_STEPS } from "./shareStream";

export type SocketSide = "inputs" | "outputs" | "params";

const MOD_CURVES = [1, 2, 0.5, 3] as const;
const MOD_POLARITIES = ["", "native", "positive", "bipolar"] as const;
const LANE_SHAPES = ["Smooth", "Linear", "Step"] as const;

const EXTRA_HELD_BASE = 200;

function portTableForOwner(
  ownerIdx: number,
  nodes: ModuleNode[],
  side: SocketSide
): readonly string[] {
  if (ownerIdx === 0) return EXPRESSION_PORTS;
  if (ownerIdx === 1 || (ownerIdx >= EXTRA_HELD_BASE && ownerIdx <= EXTRA_HELD_BASE + 2)) {
    return MAIN_HELD_PORTS;
  }
  if (ownerIdx >= 2 && ownerIdx <= 33) return PAD_PORTS;
  const node = nodes[ownerIdx - 34];
  if (!node) throw Error("Socket references missing module");
  return Object.keys(signature(node, types[node.t])[side]);
}

function resolveOwnerIndex(ownerId: string, nodes: ModuleNode[]): number {
  if (ownerId === "note") return 0;
  if (ownerId === "mainHeld") return 1;
  if (/^inst[2-4]Held$/.test(ownerId)) {
    return EXTRA_HELD_BASE + Number(ownerId.slice(4, 5)) - 2;
  }
  const padMatch = /^pad([1-9]|[12]\d|3[0-2])$/.exec(ownerId);
  if (padMatch) return 1 + Number(padMatch[1]);
  const idx = nodes.findIndex((n) => n.id === ownerId);
  return idx >= 0 ? 34 + idx : -1;
}

function ownerIdFromIndex(ownerIdx: number, nodes: ModuleNode[]): string {
  if (ownerIdx === 0) return "note";
  if (ownerIdx === 1) return "mainHeld";
  if (ownerIdx >= EXTRA_HELD_BASE && ownerIdx <= EXTRA_HELD_BASE + 2) {
    return "inst" + (ownerIdx - EXTRA_HELD_BASE + 2) + "Held";
  }
  if (ownerIdx >= 2 && ownerIdx <= 33) return "pad" + (ownerIdx - 1);
  const node = nodes[ownerIdx - 34];
  if (!node) throw Error("Socket owner index out of range");
  return node.id;
}

export function writeSocket(
  w: ByteWriter,
  nodes: ModuleNode[],
  side: SocketSide,
  socket: string
): void {
  const dot = socket.indexOf(".");
  if (dot < 0) throw Error("Malformed socket " + socket);
  const ownerId = socket.slice(0, dot);
  const port = socket.slice(dot + 1);
  const ownerIdx = resolveOwnerIndex(ownerId, nodes);
  if (ownerIdx < 0) {
    w.varint(0x3fff);
    w.str(socket);
    return;
  }
  w.varint(ownerIdx);
  w.enumOrStr(portTableForOwner(ownerIdx, nodes, side), port);
}

export function readSocket(r: ByteReader, nodes: ModuleNode[], side: SocketSide): string {
  const ownerIdx = r.varint();
  if (ownerIdx === 0x3fff) return r.str(128);
  const ownerId = ownerIdFromIndex(ownerIdx, nodes);
  const port = r.enumOrStr(portTableForOwner(ownerIdx, nodes, side));
  return ownerId + "." + port;
}

export function writeWires(w: ByteWriter, nodes: ModuleNode[], wires: Wire[]): void {
  w.varint(wires.length);
  for (const [src, dst] of wires) {
    writeSocket(w, nodes, "outputs", src);
    writeSocket(w, nodes, "inputs", dst);
  }
}

export function readWires(r: ByteReader, nodes: ModuleNode[]): Wire[] {
  const count = r.varint();
  if (count > 2048) throw Error("Too many patch cables");
  const wires: Wire[] = [];
  for (let i = 0; i < count; i++) {
    wires.push([readSocket(r, nodes, "outputs"), readSocket(r, nodes, "inputs")]);
  }
  return wires;
}

function writeModRange(w: ByteWriter, m: Mapping): void {
  const mask =
    Number(m.center !== undefined) |
    (Number(m.span !== undefined) * 2) |
    (Number(m.low !== undefined) * 4) |
    (Number(m.high !== undefined) * 8);
  w.u8(mask);
  if (m.center !== undefined) w.range16(m.center, 0, 127);
  if (m.span !== undefined) w.range16(m.span, 1, 127);
  if (m.low !== undefined) w.norm16(m.low);
  if (m.high !== undefined) w.norm16(m.high);
}

function readModRange(r: ByteReader, m: Mapping): void {
  const mask = r.u8();
  if (mask & 1) m.center = Math.round(r.range16(0, 127));
  if (mask & 2) m.span = Math.round(r.range16(1, 127));
  if (mask & 4) m.low = r.norm16();
  if (mask & 8) m.high = r.norm16();
}

function hasModRange(m: Mapping): boolean {
  return (
    m.center !== undefined || m.span !== undefined || m.low !== undefined || m.high !== undefined
  );
}

function writeSingleMod(w: ByteWriter, nodes: ModuleNode[], m: Mapping): void {
  writeSocket(w, nodes, "outputs", m.src);
  writeSocket(w, nodes, "params", m.dest);
  w.signed16(m.depth);
  const curveIdx = Math.max(0, MOD_CURVES.indexOf(m.curve as (typeof MOD_CURVES)[number]));
  const polIdx = Math.max(
    0,
    MOD_POLARITIES.indexOf((m.polarity ?? "") as (typeof MOD_POLARITIES)[number])
  );
  const hasVia = Boolean(m.via);
  const hasSlew = m.slew !== undefined && m.slew !== 0;
  const hasTransfer = Array.isArray(m.transfer);
  const hasRange = hasModRange(m);
  w.u8(
    curveIdx |
      (polIdx << 2) |
      (Number(hasVia) * 16) |
      (Number(hasSlew) * 32) |
      (Number(hasTransfer) * 64) |
      (Number(hasRange) * 128)
  );
  if (hasVia) writeSocket(w, nodes, "outputs", m.via as string);
  if (hasSlew) w.varint(Math.round((m.slew as number) * 10));
  if (hasTransfer) {
    for (const y of m.transfer as number[]) w.norm16(y);
  }
  if (hasRange) writeModRange(w, m);
}

export function writeMods(w: ByteWriter, nodes: ModuleNode[], mods: Mapping[]): void {
  w.varint(mods.length);
  for (const m of mods) writeSingleMod(w, nodes, m);
}

export function readMods(r: ByteReader, nodes: ModuleNode[]): Mapping[] {
  const count = r.varint();
  if (count > 1024) throw Error("Too many modulation routes");
  const out: Mapping[] = [];
  for (let i = 0; i < count; i++) {
    const src = readSocket(r, nodes, "outputs");
    const dest = readSocket(r, nodes, "params");
    const depth = r.signed16();
    const flags = r.u8();
    const m: Mapping = { src, dest, depth, curve: MOD_CURVES[flags & 3] ?? 1 };
    const pol = MOD_POLARITIES[(flags >>> 2) & 3];
    if (pol) m.polarity = pol;
    if (flags & 16) m.via = readSocket(r, nodes, "outputs");
    if (flags & 32) m.slew = r.varint() / 10;
    if (flags & 64) m.transfer = Array.from({ length: 33 }, () => r.norm16());
    if (flags & 128) readModRange(r, m);
    out.push(m);
  }
  return out;
}

function writeSpanNumber(w: ByteWriter, n: number): void {
  if (Number.isInteger(n)) {
    w.bool(true);
    w.varint(n);
  } else {
    w.bool(false);
    w.f64(n);
  }
}

function readSpanNumber(r: ByteReader): number {
  return r.bool() ? r.varint() : r.f64();
}

function writeMotion(w: ByteWriter, motion: Record<string, unknown>): void {
  writeSpanNumber(w, motion.span as number);
  const range = motion.range as [number, number] | undefined;
  const repeat = motion.repeat as
    | {
        start: number;
        size: number;
        paused?: boolean;
        points: number[][];
        variants: Record<string, number[][]>;
      }
    | undefined;
  w.u8(
    Number(Boolean(range)) | (Number(Boolean(repeat)) * 2) | (Number(Boolean(repeat?.paused)) * 4)
  );
  if (range) {
    w.norm16(range[0]);
    w.norm16(range[1]);
  }
  if (repeat) {
    writeSpanNumber(w, repeat.start);
    writeSpanNumber(w, repeat.size);
    w.curvePoints(repeat.points, 8);
    const variants = Object.entries(repeat.variants ?? {});
    w.varint(variants.length);
    for (const [idx, pts] of variants) {
      w.varint(Number(idx));
      w.curvePoints(pts, 8);
    }
  }
}

function readMotion(r: ByteReader): Record<string, unknown> {
  const span = readSpanNumber(r);
  const flags = r.u8();
  const motion: Record<string, unknown> = { span };
  if (flags & 1) {
    const lo = r.norm16();
    const hi = Math.max(lo + 1 / QUANT_STEPS, r.norm16());
    motion.range = [lo, Math.min(1, hi)];
  }
  if (flags & 2) {
    const start = readSpanNumber(r);
    const size = readSpanNumber(r);
    const points = r.curvePoints(8);
    const vCount = r.varint();
    if (vCount > 256) throw Error("Too many automation variants");
    const variants: Record<string, number[][]> = {};
    for (let i = 0; i < vCount; i++) {
      variants[String(r.varint())] = r.curvePoints(8);
    }
    const repeat: Record<string, unknown> = { start, size, points, variants };
    if (flags & 4) repeat.paused = true;
    motion.repeat = repeat;
  }
  return motion;
}

export function writeLaneList(w: ByteWriter, nodes: ModuleNode[], lanes: Lane[]): void {
  w.varint(lanes.length);
  for (const l of lanes) {
    writeSocket(w, nodes, "params", l.dest);
    const shapeIdx = Math.max(0, LANE_SHAPES.indexOf(l.shape as (typeof LANE_SHAPES)[number]));
    const hasMotion = l.motion !== undefined;
    w.u8(Number(Boolean(l.on)) | (shapeIdx << 1) | (Number(hasMotion) * 8));
    w.curvePoints(l.points, 8);
    if (hasMotion) writeMotion(w, l.motion as Record<string, unknown>);
  }
}

export function readLaneList(r: ByteReader, nodes: ModuleNode[]): Lane[] {
  const count = r.varint();
  if (count > 256) throw Error("Too many automation lanes");
  const out: Lane[] = [];
  for (let i = 0; i < count; i++) {
    const dest = readSocket(r, nodes, "params");
    const flags = r.u8();
    const on = (flags & 1) === 1;
    const shape = LANE_SHAPES[(flags >>> 1) & 3] ?? "Smooth";
    const points = r.curvePoints(8);
    const lane: Lane = { dest, on, shape, points };
    if (flags & 8) lane.motion = readMotion(r);
    out.push(lane);
  }
  return out;
}

export function writeEffectChain(
  w: ByteWriter,
  chain: Array<{ t: string; p: Record<string, number>; uid?: string }>
): void {
  w.varint(chain.length);
  for (const fx of chain) {
    w.enumOrStr(INSERT_EFFECTS, fx.t);
    const hasUid = typeof fx.uid === "string" && /^[0-9a-f]{8}$/.test(fx.uid);
    w.bool(hasUid);
    if (hasUid) w.u32(Number.parseInt(fx.uid!, 16));
    const keys = Object.keys(types[fx.t].params);
    for (const k of keys) w.norm16(fx.p[k]);
  }
}

export function readEffectChain(
  r: ByteReader
): Array<{ t: string; p: Record<string, number>; uid?: string }> {
  const len = r.varint();
  if (len > 12) throw Error("Insert chain exceeds limit");
  const out: Array<{ t: string; p: Record<string, number>; uid?: string }> = [];
  for (let i = 0; i < len; i++) {
    const t = r.enumOrStr(INSERT_EFFECTS);
    if (!Object.hasOwn(types, t)) throw Error("Unknown insert effect " + t);
    const hasUid = r.bool();
    const uid = hasUid ? r.u32().toString(16).padStart(8, "0") : undefined;
    const p: Record<string, number> = {};
    for (const k of Object.keys(types[t].params)) p[k] = r.norm16();
    out.push(uid ? { t, p, uid } : { t, p });
  }
  return out;
}
