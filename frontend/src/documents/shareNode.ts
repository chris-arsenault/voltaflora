import type { ModuleNode, Parameter } from "../engine/model";
import { make, types, actual, norm, faderPosition } from "../modules/modules";
import { signature } from "../engine/voices";
import { banks } from "../samples/banks";
import {
  directions,
  kinds,
  modes,
  orders,
  sequenceDefaults,
  steals,
  times,
} from "../sequencing/sequencing";
import {
  MODULE_TYPES,
  NODE_OPTION_KEYS,
  PCM_UNSUPPORTED_ERROR,
  SAMPLE_BANKS,
} from "./shareRegistry";
import { ByteReader, ByteWriter, QUANT_STEPS, quantizeNorm } from "./shareStream";

const SCOPES = ["auto", "voice", "shared"] as const;
const SECTIONS = ["", "A", "B", "C"] as const;
const CURVE_SIZES = [33, 129, 513] as const;
const SEQ_RATES = Object.keys(times);
const INT_SEQ_LANES = new Set(["pitch", "gate", "slide", "ratchet", "mask", "curve", "ratio"]);
const NORM_SEQ_LANES = new Set(["velocity", "accent", "chance", "offset"]);
const SKIP_NODE_KEYS = new Set(["id", "t", "p", "scope", "section", "channels", "seq", "curve"]);

const SEQ_ENUMS: Record<string, readonly string[]> = {
  rate: SEQ_RATES,
  yRate: SEQ_RATES,
  direction: directions,
  yDirection: directions,
  mode: modes,
  order: orders,
  kind: kinds,
  steal: steals,
};

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function writeNodeId(w: ByteWriter, type: string, id: string): void {
  if (id === type) return w.u8(0);
  const prefix = type + "_";
  if (id.startsWith(prefix) && /^[0-9a-f]{8}$/.test(id.slice(prefix.length))) {
    const num = Number.parseInt(id.slice(prefix.length), 16);
    if (num <= 0x3fff) {
      w.u8(1);
      w.varint(num);
      return;
    }
    w.u8(2);
    w.u32(num);
    return;
  }
  w.u8(3);
  w.str(id);
}

function readNodeId(r: ByteReader, type: string): string {
  const mode = r.u8();
  if (mode === 0) return type;
  if (mode === 1) return type + "_" + r.varint().toString(16).padStart(8, "0");
  if (mode === 2) return type + "_" + r.u32().toString(16).padStart(8, "0");
  if (mode === 3) return r.str(64);
  throw Error("Invalid module ID encoding");
}

function encodeChannelCode(ch: string): number {
  const fixed = ["Main", "Drums", "A", "B", "C"].indexOf(ch);
  if (fixed >= 0) return fixed;
  if (/^Inst[2-4]$/.test(ch)) return 59 + Number(ch.slice(4));
  if (/^In[1-9]\d*$/.test(ch)) {
    const num = Number(ch.slice(2));
    if (num <= 56) return 4 + num;
  }
  throw Error("Invalid mixer channel " + ch);
}

function decodeChannelCode(code: number): string {
  const fixed = ["Main", "Drums", "A", "B", "C"];
  if (code < 5) return fixed[code];
  if (code >= 61 && code <= 63) return "Inst" + (code - 59);
  return "In" + (code - 4);
}

function writeChannels(w: ByteWriter, channels: string[]): void {
  w.varint(channels.length);
  for (const ch of channels) w.varint(encodeChannelCode(ch));
}

function readChannels(r: ByteReader): string[] {
  const count = r.varint();
  if (count > 64) throw Error("Too many mixer channels");
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(decodeChannelCode(r.varint()));
  return out;
}

function writeSeqLane(w: ByteWriter, key: string, arr: number[], defArr: number[]): void {
  let active = arr.length;
  while (active > 0 && arr[active - 1] === defArr[active - 1]) active--;
  w.varint(active);
  for (let i = 0; i < active; i++) {
    if (INT_SEQ_LANES.has(key)) w.zigzag(arr[i]);
    else if (NORM_SEQ_LANES.has(key)) w.norm16(arr[i]);
    else w.signed16(arr[i]);
  }
}

function readSeqLane(r: ByteReader, key: string, defArr: number[]): number[] {
  const out = [...defArr];
  const active = r.varint();
  if (active > out.length) throw Error("Sequencer lane exceeds capacity");
  for (let i = 0; i < active; i++) {
    if (INT_SEQ_LANES.has(key)) out[i] = r.zigzag();
    else if (key === "offset") out[i] = Math.min((QUANT_STEPS - 1) / QUANT_STEPS, r.norm16());
    else if (NORM_SEQ_LANES.has(key)) out[i] = r.norm16();
    else out[i] = r.signed16();
  }
  return out;
}

function writeSeq(w: ByteWriter, type: string, seq: Record<string, unknown>): void {
  const def = sequenceDefaults(type) as Record<string, unknown>;
  const keys = Object.keys(def);
  let mask = 0;
  for (let i = 0; i < keys.length; i++) {
    if (!sameJson(seq[keys[i]], def[keys[i]])) mask |= 1 << i;
  }
  w.varint(mask);
  for (let i = 0; i < keys.length; i++) {
    if ((mask & (1 << i)) === 0) continue;
    const k = keys[i];
    const v = seq[k];
    if (Array.isArray(def[k])) writeSeqLane(w, k, v as number[], def[k] as number[]);
    else if (SEQ_ENUMS[k]) w.enumOrStr(SEQ_ENUMS[k], v as string);
    else if (typeof def[k] === "boolean") w.bool(Boolean(v));
    else w.varint(v as number);
  }
}

function readSeq(r: ByteReader, type: string): Record<string, unknown> {
  const def = sequenceDefaults(type) as Record<string, unknown>;
  if (!def) throw Error("Module does not accept sequencer state");
  const keys = Object.keys(def);
  const mask = r.varint();
  const out: Record<string, unknown> = structuredClone(def);
  for (let i = 0; i < keys.length; i++) {
    if ((mask & (1 << i)) === 0) continue;
    const k = keys[i];
    if (Array.isArray(def[k])) out[k] = readSeqLane(r, k, def[k] as number[]);
    else if (SEQ_ENUMS[k]) out[k] = r.enumOrStr(SEQ_ENUMS[k]);
    else if (typeof def[k] === "boolean") out[k] = r.bool();
    else out[k] = r.varint();
  }
  return out;
}

function defaultParamValue(base: ModuleNode, key: string): number {
  if (Object.hasOwn(base.p, key)) return base.p[key];
  if (base.t === "bus" && key.endsWith("Level")) return 0.5;
  if (key.endsWith("Pan")) return 0.5;
  if (key.includes("Send")) return 0;
  if (key.endsWith("Vol")) return faderPosition(1);
  return 0;
}

function snapParam(spec: Parameter, raw: number): number {
  if (!spec[4]) return raw;
  const exact = norm(spec, actual(spec, raw));
  return Math.abs(exact - raw) <= 1 / QUANT_STEPS ? exact : raw;
}

function writeParams(w: ByteWriter, node: ModuleNode, base: ModuleNode): void {
  const specs = signature(node, types[node.t]).params as Record<string, Parameter>;
  const keys = Object.keys(specs);
  const changed: Array<[number, number]> = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const q = quantizeNorm(node.p[k]);
    const dq = quantizeNorm(defaultParamValue(base, k));
    if (q !== dq) changed.push([i, q]);
  }
  w.varint(changed.length);
  for (const [idx, q] of changed) {
    w.varint(idx);
    w.u16(q);
  }
}

function readParams(r: ByteReader, node: ModuleNode, base: ModuleNode): void {
  const specs = signature(node, types[node.t]).params as Record<string, Parameter>;
  const keys = Object.keys(specs);
  node.p = {};
  for (const k of keys) node.p[k] = defaultParamValue(base, k);
  const count = r.varint();
  if (count > keys.length) throw Error("Too many parameter entries");
  for (let i = 0; i < count; i++) {
    const idx = r.varint();
    if (idx >= keys.length) throw Error("Parameter index out of range");
    const key = keys[idx];
    node.p[key] = snapParam(specs[key], r.norm16());
  }
}

function writeSpectrum(w: ByteWriter, spectrum: number[]): void {
  let lo = 0;
  let hi = 0;
  const active: number[] = [];
  for (let i = 0; i < 64; i++) {
    const q = quantizeNorm(spectrum[i]);
    if (q > 0) {
      if (i < 32) lo |= 1 << i;
      else hi |= 1 << (i - 32);
      active.push(q);
    }
  }
  w.u32(lo);
  w.u32(hi);
  for (const q of active) w.u16(q);
}

function readSpectrum(r: ByteReader): number[] {
  const lo = r.u32();
  const hi = r.u32();
  const out = new Array<number>(64).fill(0);
  for (let i = 0; i < 64; i++) {
    const bit = i < 32 ? (lo >>> i) & 1 : (hi >>> (i - 32)) & 1;
    if (bit) out[i] = r.norm16();
  }
  return out;
}

function writeSampleOption(w: ByteWriter, sample: unknown): void {
  if (typeof sample === "number") {
    w.u8(0);
    w.u8(sample);
    return;
  }
  const obj = sample as { bank?: string; version?: number; name?: string };
  if (!obj || typeof obj.bank !== "string") throw Error(PCM_UNSUPPORTED_ERROR);
  w.u8(1);
  w.enumOrStr(SAMPLE_BANKS, obj.bank);
  w.varint(obj.version ?? 1);
  const stdName = banks[obj.bank]?.name;
  const customName = typeof obj.name === "string" && obj.name !== stdName;
  w.bool(customName);
  if (customName) w.str(obj.name!);
}

function readSampleOption(r: ByteReader): unknown {
  const tag = r.u8();
  if (tag === 0) return r.u8();
  if (tag !== 1) throw Error("Unsupported sample tag");
  const bank = r.enumOrStr(SAMPLE_BANKS);
  const version = r.varint();
  const hasCustomName = r.bool();
  const name = hasCustomName ? r.str(96) : (banks[bank]?.name ?? bank);
  return { bank, version, name };
}

const EXTRA_SCALAR_TAGS: Record<string, (w: ByteWriter, val: unknown) => void> = {
  spectrum: (w, val) => {
    w.u8(1);
    writeSpectrum(w, val as number[]);
  },
  points: (w, val) => {
    w.u8(2);
    w.curvePoints(val as number[][], 5);
  },
  sample: (w, val) => {
    w.u8(3);
    writeSampleOption(w, val);
  },
  bend: (w, val) => {
    w.u8(4);
    w.norm16(val as number);
  },
  phase: (w, val) => {
    w.u8(5);
    w.norm16(val as number);
  },
  evolve: (w, val) => {
    w.u8(6);
    w.signed16(val as number);
  },
};

function writeExtraOption(w: ByteWriter, key: string, val: unknown): void {
  const direct = EXTRA_SCALAR_TAGS[key];
  if (direct) return direct(w, val);
  if (key === "bundle" && typeof val === "string" && /^group_[0-9a-f]{8}$/.test(val)) {
    w.u8(7);
    w.u32(Number.parseInt(val.slice(6), 16));
    return;
  }
  w.u8(8);
  w.enumOrStr(NODE_OPTION_KEYS, key);
  w.value(val);
}

function readExtraOption(r: ByteReader, node: ModuleNode): boolean {
  const tag = r.u8();
  if (tag === 0) return false;
  if (tag === 1) node.spectrum = readSpectrum(r);
  else if (tag === 2) node.points = r.curvePoints(5);
  else if (tag === 3) node.sample = readSampleOption(r);
  else if (tag === 4) node.bend = r.norm16();
  else if (tag === 5) node.phase = r.norm16();
  else if (tag === 6) node.evolve = r.signed16();
  else if (tag === 7) node.bundle = "group_" + r.u32().toString(16).padStart(8, "0");
  else if (tag === 8) {
    const key = r.enumOrStr(NODE_OPTION_KEYS);
    node[key] = r.value();
  } else throw Error("Unknown module option tag");
  return true;
}

function collectExtraOptions(node: ModuleNode, base: ModuleNode): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const [k, v] of Object.entries(node)) {
    if (SKIP_NODE_KEYS.has(k) || v === undefined) continue;
    if (!sameJson(v, base[k])) out.push([k, v]);
  }
  return out;
}

function writeCustomCurve(w: ByteWriter, curve: number[]): void {
  const sizeIdx = CURVE_SIZES.indexOf(curve.length as (typeof CURVE_SIZES)[number]);
  if (sizeIdx < 0) throw Error("Unsupported LFO curve length");
  w.u8(sizeIdx);
  for (const y of curve) w.signed16(y);
}

export function writeModuleNode(w: ByteWriter, node: ModuleNode): void {
  const base = make(node.t);
  w.enumOrStr(MODULE_TYPES, node.t);
  writeNodeId(w, node.t, node.id);
  const scopeIdx = Math.max(0, SCOPES.indexOf((node.scope ?? "auto") as (typeof SCOPES)[number]));
  const secIdx = Math.max(0, SECTIONS.indexOf((node.section ?? "") as (typeof SECTIONS)[number]));
  const hasChannels = Array.isArray(node.channels);
  const hasSeq = node.seq !== undefined;
  const hasCurve = Array.isArray(node.curve) && !sameJson(node.curve, base.curve);
  const extras = collectExtraOptions(node, base);
  const flags =
    scopeIdx |
    (secIdx << 2) |
    (Number(hasChannels) * 16) |
    (Number(hasSeq) * 32) |
    (Number(hasCurve) * 64) |
    (Number(extras.length > 0) * 128);
  w.u8(flags);
  if (hasChannels) writeChannels(w, node.channels as string[]);
  if (hasSeq) writeSeq(w, node.t, node.seq as Record<string, unknown>);
  for (const [k, v] of extras) writeExtraOption(w, k, v);
  if (extras.length > 0) w.u8(0);
  writeParams(w, node, base);
  if (hasCurve) writeCustomCurve(w, node.curve as number[]);
}

export function readModuleNode(r: ByteReader): ModuleNode {
  const type = r.enumOrStr(MODULE_TYPES);
  if (!Object.hasOwn(types, type)) throw Error("Unknown module type " + type);
  const id = readNodeId(r, type);
  const base = make(type, id);
  const node: ModuleNode = structuredClone(base);
  const flags = r.u8();
  node.scope = SCOPES[flags & 3] ?? "auto";
  const sec = SECTIONS[(flags >>> 2) & 3];
  if (sec) node.section = sec;
  if (flags & 16) node.channels = readChannels(r);
  if (flags & 32) node.seq = readSeq(r, type);
  if (flags & 128) {
    while (readExtraOption(r, node)) {
      // Read tagged options until sentinel 0
    }
  }
  readParams(r, node, base);
  if (flags & 64) {
    const len = CURVE_SIZES[r.u8()];
    if (!len) throw Error("Invalid LFO curve size code");
    node.curve = Array.from({ length: len }, () => r.signed16());
  }
  return node;
}
