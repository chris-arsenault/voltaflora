// Minimal WebAssembly binary writer: growable bytes, LEB128 integers and section framing.

export const I32 = 0x7f;
export const F64 = 0x7c;
export const V128 = 0x7b;

export class CodeWriter {
  private buf = new Uint8Array(1024);
  private view = new DataView(this.buf.buffer);
  length = 0;

  private reserve(extra: number): void {
    if (this.length + extra <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.length + extra));
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  get bytes(): Uint8Array {
    return this.buf.subarray(0, this.length);
  }

  op(...codes: number[]): void {
    this.reserve(codes.length);
    for (const c of codes) this.buf[this.length++] = c;
  }

  append(other: Uint8Array): void {
    this.reserve(other.length);
    this.buf.set(other, this.length);
    this.length += other.length;
  }

  u32(value: number): void {
    this.reserve(5);
    let rest = value >>> 0;
    while (rest > 0x7f) {
      this.buf[this.length++] = (rest & 0x7f) | 0x80;
      rest >>>= 7;
    }
    this.buf[this.length++] = rest;
  }

  private s32(value: number): void {
    this.reserve(5);
    let rest = value | 0;
    for (;;) {
      const low = rest & 0x7f;
      rest >>= 7;
      const done = (rest === 0 && (low & 0x40) === 0) || (rest === -1 && (low & 0x40) !== 0);
      this.buf[this.length++] = done ? low : low | 0x80;
      if (done) return;
    }
  }

  private rawF64(value: number): void {
    this.reserve(8);
    this.view.setFloat64(this.length, value, true);
    this.length += 8;
  }

  name(text: string): void {
    this.u32(text.length);
    for (let i = 0; i < text.length; i++) this.op(text.charCodeAt(i));
  }

  i32Const(value: number): void {
    this.op(0x41);
    this.s32(value);
  }

  f64Const(value: number): void {
    this.op(0x44);
    this.rawF64(value);
  }

  v128Const(value: number): void {
    this.simd(12);
    this.rawF64(value);
    this.rawF64(value);
  }

  simd(code: number): void {
    this.op(0xfd);
    this.u32(code);
  }

  getLocal(index: number): void {
    this.op(0x20);
    this.u32(index);
  }

  getGlobal(index: number): void {
    this.op(0x23);
    this.u32(index);
  }

  setLocal(index: number): void {
    this.op(0x21);
    this.u32(index);
  }

  teeLocal(index: number): void {
    this.op(0x22);
    this.u32(index);
  }

  call(index: number): void {
    this.op(0x10);
    this.u32(index);
  }

  f64Load(offset = 0): void {
    this.op(0x2b, 3);
    this.u32(offset);
  }

  f64Store(offset = 0): void {
    this.op(0x39, 3);
    this.u32(offset);
  }

  v128Load(offset = 0): void {
    this.simd(0);
    this.op(3);
    this.u32(offset);
  }

  v128Store(offset = 0): void {
    this.simd(11);
    this.op(3);
    this.u32(offset);
  }

  /** Appends a length-prefixed block such as a section or function body. */
  framed(body: CodeWriter): void {
    this.u32(body.length);
    this.append(body.bytes);
  }

  section(id: number, count: number, write: (body: CodeWriter) => void): void {
    const body = new CodeWriter();
    body.u32(count);
    write(body);
    this.op(id);
    this.framed(body);
  }
}
