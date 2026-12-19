import { ESCAPE_CODE } from "./shareRegistry";

// 65534 (even) gives 16-bit resolution while preserving exact 0, 0.5, and 1.0.
export const QUANT_STEPS = 65534;
export const SIGNED_STEPS = 32767;
const MAX_COMPRESSED_BYTES = 262144;
const MAX_DECOMPRESSED_BYTES = 4194304;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function quantizeNorm(v: number): number {
  const clamped = Math.max(0, Math.min(1, v));
  return Math.round(clamped * QUANT_STEPS);
}

export function dequantizeNorm(q: number): number {
  if (q > QUANT_STEPS) throw Error("Out-of-range quantized control");
  return q / QUANT_STEPS;
}

export function quantizeSigned(v: number): number {
  const clamped = Math.max(-1, Math.min(1, v));
  return Math.round(clamped * SIGNED_STEPS);
}

export function dequantizeSigned(q: number): number {
  if (q < -SIGNED_STEPS || q > SIGNED_STEPS) throw Error("Out-of-range signed control");
  return q / SIGNED_STEPS;
}

export function quantizeRange(v: number, lo: number, hi: number): number {
  return quantizeNorm((v - lo) / (hi - lo));
}

export function dequantizeRange(q: number, lo: number, hi: number): number {
  return lo + dequantizeNorm(q) * (hi - lo);
}

function quantizeInteriorX(points: number[][]): number[] {
  const interior = points
    .slice(1, -1)
    .map(([x]) => Math.max(1, Math.min(QUANT_STEPS - 1, quantizeNorm(x))));
  for (let i = 1; i < interior.length; i++) {
    if (interior[i] <= interior[i - 1]) interior[i] = interior[i - 1] + 1;
  }
  for (let i = interior.length - 1; i >= 0; i--) {
    const ceil = QUANT_STEPS - (interior.length - i);
    if (interior[i] > ceil) interior[i] = ceil;
  }
  return interior;
}

export class ByteWriter {
  private buf = new Uint8Array(1024);
  private pos = 0;
  private scratch = new DataView(new ArrayBuffer(8));

  private grow(extra: number): void {
    if (this.pos + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.pos + extra) next *= 2;
    const copy = new Uint8Array(next);
    copy.set(this.buf.subarray(0, this.pos));
    this.buf = copy;
  }

  u8(v: number): void {
    this.grow(1);
    this.buf[this.pos++] = v & 0xff;
  }

  bool(v: boolean): void {
    this.u8(v ? 1 : 0);
  }

  u16(v: number): void {
    this.grow(2);
    this.buf[this.pos++] = v & 0xff;
    this.buf[this.pos++] = (v >>> 8) & 0xff;
  }

  i16(v: number): void {
    this.u16(v < 0 ? 0x10000 + v : v);
  }

  u32(v: number): void {
    this.grow(4);
    this.scratch.setUint32(0, v >>> 0, true);
    for (let i = 0; i < 4; i++) this.buf[this.pos++] = this.scratch.getUint8(i);
  }

  f64(v: number): void {
    this.grow(8);
    this.scratch.setFloat64(0, v, true);
    for (let i = 0; i < 8; i++) this.buf[this.pos++] = this.scratch.getUint8(i);
  }

  varint(n: number): void {
    let v = Math.max(0, Math.trunc(n));
    while (v >= 0x80) {
      this.u8((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    this.u8(v);
  }

  zigzag(n: number): void {
    const v = Math.trunc(n);
    this.varint(v >= 0 ? v * 2 : -v * 2 - 1);
  }

  norm16(v: number): void {
    this.u16(quantizeNorm(v));
  }

  signed16(v: number): void {
    this.i16(quantizeSigned(v));
  }

  range16(v: number, lo: number, hi: number): void {
    this.u16(quantizeRange(v, lo, hi));
  }

  bytes(chunk: Uint8Array): void {
    this.varint(chunk.length);
    this.grow(chunk.length);
    this.buf.set(chunk, this.pos);
    this.pos += chunk.length;
  }

  str(s: string): void {
    this.bytes(encoder.encode(s));
  }

  enumOrStr(table: readonly string[], value: string): void {
    const idx = table.indexOf(value);
    if (idx >= 0 && idx < ESCAPE_CODE) {
      this.u8(idx);
      return;
    }
    this.u8(ESCAPE_CODE);
    this.str(value);
  }

  curvePoints(points: number[][], cMax = 8): void {
    if (points.length < 2) throw Error("Curve requires at least two points");
    this.varint(points.length);
    const interior = quantizeInteriorX(points);
    for (let i = 0; i < points.length; i++) {
      if (i > 0 && i < points.length - 1) this.u16(interior[i - 1]);
      this.writeCurvePointY(points[i], cMax);
    }
  }

  private writeCurvePointY(point: number[], cMax: number): void {
    const [, y, c = 1] = point;
    const hasCurve = Math.abs(c - 1) > 1e-6;
    this.u16(quantizeNorm(y));
    this.bool(hasCurve);
    if (hasCurve) this.range16(c, 0.1, cMax);
  }

  private writeNumberValue(val: number): void {
    if (Number.isInteger(val) && Math.abs(val) <= 0x1fffffff) {
      this.u8(4);
      this.zigzag(val);
      return;
    }
    this.u8(5);
    this.f64(val);
  }

  private writeArrayValue(val: unknown[]): void {
    this.u8(7);
    this.varint(val.length);
    for (const item of val) this.value(item);
  }

  private writeObjectValue(val: Record<string, unknown>): void {
    const entries = Object.entries(val).filter(([, v]) => v !== undefined);
    this.u8(8);
    this.varint(entries.length);
    for (const [k, v] of entries) {
      this.str(k);
      this.value(v);
    }
  }

  value(val: unknown): void {
    if (val === null || val === undefined) return this.u8(val === null ? 0 : 1);
    if (typeof val === "boolean") return this.u8(val ? 3 : 2);
    if (typeof val === "number") return this.writeNumberValue(val);
    if (typeof val === "string") {
      this.u8(6);
      this.str(val);
      return;
    }
    if (Array.isArray(val)) return this.writeArrayValue(val);
    if (typeof val === "object") return this.writeObjectValue(val as Record<string, unknown>);
    throw Error("Unsupported value in share payload");
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

export class ByteReader {
  private pos = 0;
  private view: DataView;

  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get done(): boolean {
    return this.pos >= this.buf.length;
  }

  private need(n: number): void {
    if (this.pos + n > this.buf.length) throw Error("Truncated share link");
  }

  u8(): number {
    this.need(1);
    return this.buf[this.pos++];
  }

  bool(): boolean {
    const b = this.u8();
    if (b > 1) throw Error("Invalid boolean flag in share link");
    return b === 1;
  }

  u16(): number {
    this.need(2);
    const lo = this.buf[this.pos++];
    const hi = this.buf[this.pos++];
    return lo | (hi << 8);
  }

  i16(): number {
    const v = this.u16();
    return v >= 0x8000 ? v - 0x10000 : v;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    if (!Number.isFinite(v)) throw Error("Non-finite number in share link");
    return v;
  }

  varint(): number {
    let result = 0;
    let mult = 1;
    for (let i = 0; i < 6; i++) {
      const b = this.u8();
      result += (b & 0x7f) * mult;
      if ((b & 0x80) === 0) return result;
      mult *= 128;
    }
    throw Error("Malformed varint in share link");
  }

  zigzag(): number {
    const n = this.varint();
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
  }

  norm16(): number {
    return dequantizeNorm(this.u16());
  }

  signed16(): number {
    return dequantizeSigned(this.i16());
  }

  range16(lo: number, hi: number): number {
    return dequantizeRange(this.u16(), lo, hi);
  }

  bytes(maxLen = MAX_DECOMPRESSED_BYTES): Uint8Array {
    const len = this.varint();
    if (len > maxLen) throw Error("Share link field exceeds maximum length");
    this.need(len);
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  str(maxLen = 4096): string {
    return decoder.decode(this.bytes(maxLen));
  }

  enumOrStr(table: readonly string[]): string {
    const code = this.u8();
    if (code === ESCAPE_CODE) return this.str(256);
    if (code >= table.length) throw Error("Unknown dictionary code in share link");
    return table[code];
  }

  private curvePointX(index: number, count: number): number {
    if (index === 0) return 0;
    if (index === count - 1) return 1;
    return this.norm16();
  }

  curvePoints(cMax = 8): number[][] {
    const count = this.varint();
    if (count < 2 || count > 2048) throw Error("Invalid curve point count");
    const points: number[][] = [];
    for (let i = 0; i < count; i++) {
      const x = this.curvePointX(i, count);
      const y = this.norm16();
      const hasCurve = this.bool();
      points.push(hasCurve ? [x, y, this.range16(0.1, cMax)] : [x, y]);
    }
    return points;
  }

  value(depth = 0): unknown {
    if (depth > 8) throw Error("Share link nesting too deep");
    const tag = this.u8();
    if (tag <= 3) return [null, undefined, false, true][tag];
    if (tag === 4) return this.zigzag();
    if (tag === 5) return this.f64();
    if (tag === 6) return this.str(16384);
    if (tag === 7) return this.readArray(depth);
    if (tag === 8) return this.readObject(depth);
    throw Error("Unknown value tag in share link");
  }

  private readArray(depth: number): unknown[] {
    const len = this.varint();
    if (len > 4096) throw Error("Array too large in share link");
    const out: unknown[] = [];
    for (let i = 0; i < len; i++) out.push(this.value(depth + 1));
    return out;
  }

  private readObject(depth: number): Record<string, unknown> {
    const len = this.varint();
    if (len > 256) throw Error("Object too large in share link");
    const out: Record<string, unknown> = {};
    for (let i = 0; i < len; i++) {
      const key = this.str(128);
      if (key === "__proto__" || key === "prototype" || key === "constructor") {
        throw Error("Forbidden property name in share link");
      }
      out[key] = this.value(depth + 1);
    }
    return out;
  }
}

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function toBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += B64URL[(triplet >>> 18) & 63];
    out += B64URL[(triplet >>> 12) & 63];
    if (i + 1 < bytes.length) out += B64URL[(triplet >>> 6) & 63];
    if (i + 2 < bytes.length) out += B64URL[triplet & 63];
  }
  return out;
}

export function fromBase64Url(text: string): Uint8Array {
  if (!text || text.length % 4 === 1 || /[^A-Za-z0-9\-_]/.test(text)) {
    throw Error("Invalid share link encoding");
  }
  const len = Math.floor((text.length * 3) / 4);
  if (len > MAX_COMPRESSED_BYTES) throw Error("Share link is too large");
  const out = new Uint8Array(len);
  let k = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = B64URL.indexOf(text[i]);
    const c1 = B64URL.indexOf(text[i + 1]);
    const c2 = i + 2 < text.length ? B64URL.indexOf(text[i + 2]) : 0;
    const c3 = i + 3 < text.length ? B64URL.indexOf(text[i + 3]) : 0;
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[k++] = (triplet >>> 16) & 0xff;
    if (i + 2 < text.length) out[k++] = (triplet >>> 8) & 0xff;
    if (i + 3 < text.length) out[k++] = triplet & 0xff;
  }
  return out;
}

async function pumpLimited(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw Error("Share link exceeds maximum size");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function deflateBytes(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate-raw");
  const writer = cs.writable.getWriter();
  const writing = writer.write(new Uint8Array(input)).then(() => writer.close());
  const [compressed] = await Promise.all([pumpLimited(cs.readable, MAX_COMPRESSED_BYTES), writing]);
  return compressed;
}

export async function inflateBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (compressed.byteLength > MAX_COMPRESSED_BYTES) throw Error("Share link is too large");
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const writing = writer.write(new Uint8Array(compressed)).then(() => writer.close());
  writing.catch(() => {});
  const out = await pumpLimited(ds.readable, MAX_DECOMPRESSED_BYTES);
  await writing;
  return out;
}
