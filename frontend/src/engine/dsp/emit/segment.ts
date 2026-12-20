// Per-segment register access: maps traced registers to WASM locals, mirrored to kernel memory
// when another segment, a solver or the host can observe them.

import { SEG_POLY_TICK16, SOLVER_OPCODE_BASE } from "../../../audio/wasmAbi";
import { type ProgramCode, registersOf, type SegmentCode } from "./registers";
import { CodeWriter, F64, I32, V128 } from "./writer";

export interface KernelAddresses {
  readonly kernel: number;
  readonly regsS1: number;
  readonly regsV4: number;
  readonly states: readonly number[];
}

export interface ProgramContext {
  readonly code: ProgramCode;
  readonly at: KernelAddresses;
  /** Function index of each imported kernel helper. */
  readonly imports: ReadonlyMap<string, number>;
}

/** Function parameters of every segment body. */
export const PARAM = { base: 0, group: 1, idle: 2, active: 3 } as const;

const TMP_I32 = 4;
const TMP_F64 = 5;
const REGS_F64 = 6;
const V4_BYTES = 32;

const common = (a: Set<number>, b: Set<number>) => new Set([...a].filter((r) => b.has(r)));

function assignLocals(locals: Map<number, number>, regs: readonly number[]): void {
  for (const r of regs) if (!locals.has(r)) locals.set(r, locals.size);
}

export type Push = () => void;
export type PushHalf = (half: number) => void;

export class SegmentEmitter {
  readonly w = new CodeWriter();
  readonly lanes: number;
  /** Each V4 register is two f64x2 halves; parts with one or two voices only need the first. */
  readonly halves: number;
  readonly tmpI32 = TMP_I32;
  readonly tmpF64 = TMP_F64;
  private readonly s1Local = new Map<number, number>();
  private readonly v4Local = new Map<number, number>();
  private readonly tmpV128: number;
  private readonly maskV128: number;
  private readonly regsV128: number;
  private loadedS1 = new Set<number>();
  private loadedV4 = new Set<number>();
  private readonly scopes: Array<{ s1: Set<number>; v4: Set<number> }> = [];

  constructor(
    readonly ctx: ProgramContext,
    readonly seg: SegmentCode,
    readonly index: number
  ) {
    this.lanes = ctx.code.activeLanes;
    this.halves = this.lanes > 2 ? 2 : 1;
    for (const op of seg.ops) {
      if (op[0] >= SOLVER_OPCODE_BASE) continue;
      const regs = registersOf(op);
      assignLocals(this.s1Local, regs.s1);
      assignLocals(this.v4Local, regs.v4);
    }
    this.tmpV128 = REGS_F64 + this.s1Local.size;
    this.maskV128 = this.tmpV128 + this.halves;
    this.regsV128 = this.maskV128 + this.halves;
    if (seg.poly && this.lanes > 1) this.emitIdleMasks();
  }

  /** Encoded function body, including its local declarations. */
  finish(): CodeWriter {
    const body = new CodeWriter();
    body.u32(3);
    body.u32(1);
    body.op(I32);
    body.u32(1 + this.s1Local.size);
    body.op(F64);
    body.u32((2 + this.v4Local.size) * this.halves);
    body.op(V128);
    body.append(this.w.bytes);
    body.op(0x0b);
    return body;
  }

  /** Expands the idle lane bits into full-width masks that keep sleeping voices untouched. */
  private emitIdleMasks(): void {
    const w = this.w;
    const laneMask = (lane: number) => {
      w.op(0x42, 0);
      w.getLocal(PARAM.idle);
      w.i32Const(lane);
      w.op(0x76);
      w.i32Const(1);
      w.op(0x71, 0xad, 0x7d);
    };
    for (let h = 0; h < this.halves; h++) {
      laneMask(h * 2);
      w.simd(18);
      laneMask(h * 2 + 1);
      w.simd(30);
      w.op(1);
      w.setLocal(this.maskV128 + h);
    }
  }

  callImport(name: string): void {
    const index = this.ctx.imports.get(name);
    if (index === undefined) throw new Error(`Unknown kernel import ${name}.`);
    this.w.call(index);
  }

  // Scalar registers ------------------------------------------------------------------------

  private scalarLocal(reg: number): number {
    return REGS_F64 + this.s1Local.get(reg)!;
  }

  private scalarAddress(reg: number): number {
    return this.ctx.at.regsS1 + reg * 8;
  }

  getS1(reg: number): void {
    const constant = this.ctx.code.constS1.get(reg);
    if (constant !== undefined) {
      this.w.f64Const(constant);
      return;
    }
    const local = this.scalarLocal(reg);
    if (this.loadedS1.has(reg)) {
      this.w.getLocal(local);
      return;
    }
    if (!this.ctx.code.memory.s1.has(reg))
      throw new Error(`Register s1[${reg}] read before write.`);
    this.w.i32Const(this.scalarAddress(reg));
    this.w.f64Load();
    this.w.teeLocal(local);
    this.loadedS1.add(reg);
  }

  /** Stores the f64 on the stack into a scalar register. */
  setS1(reg: number): void {
    const local = this.scalarLocal(reg);
    this.w.setLocal(local);
    this.loadedS1.add(reg);
    if (!this.ctx.code.memory.s1.has(reg)) return;
    this.w.i32Const(this.scalarAddress(reg));
    this.w.getLocal(local);
    this.w.f64Store();
  }

  // Voice registers -------------------------------------------------------------------------

  private voiceLocal(reg: number, half: number): number {
    return this.regsV128 + this.v4Local.get(reg)! * this.halves + half;
  }

  /** Absolute address of one lane of a voice register. */
  laneAddress(reg: number, lane: number): number {
    const group = lane >> 2;
    return this.ctx.at.regsV4 + (group * this.ctx.code.numV4 + reg) * V4_BYTES + (lane & 3) * 8;
  }

  getV4(reg: number, half: number): void {
    const constant = this.ctx.code.constV4.get(reg);
    if (constant !== undefined) {
      this.w.v128Const(constant);
      return;
    }
    if (!this.loadedV4.has(reg)) this.loadV4(reg);
    this.w.getLocal(this.voiceLocal(reg, half));
  }

  private loadV4(reg: number): void {
    if (!this.ctx.code.memory.v4.has(reg))
      throw new Error(`Register v4[${reg}] read before write.`);
    for (let h = 0; h < this.halves; h++) {
      this.w.getLocal(PARAM.base);
      this.w.v128Load(reg * V4_BYTES + h * 16);
      this.w.setLocal(this.voiceLocal(reg, h));
    }
    this.loadedV4.add(reg);
  }

  /** Assigns a voice register from `push`, which leaves one f64x2 half on the stack per call. */
  setV4(reg: number, push: PushHalf): void {
    for (let h = 0; h < this.halves; h++) {
      push(h);
      this.w.setLocal(this.voiceLocal(reg, h));
    }
    this.loadedV4.add(reg);
    if (!this.ctx.code.memory.v4.has(reg)) return;
    const masked = this.seg.kind !== SEG_POLY_TICK16;
    for (let h = 0; h < this.halves; h++) {
      const offset = reg * V4_BYTES + h * 16;
      this.w.getLocal(PARAM.base);
      const next = () => this.w.getLocal(this.voiceLocal(reg, h));
      if (masked) {
        this.keepIdle(
          h,
          () => {
            this.w.getLocal(PARAM.base);
            this.w.v128Load(offset);
          },
          next
        );
      } else next();
      this.w.v128Store(offset);
    }
  }

  /** Pushes `next`, substituting `previous` in lanes whose voice is asleep. */
  keepIdle(half: number, previous: Push, next: Push): void {
    if (this.lanes === 1) {
      next();
      return;
    }
    previous();
    next();
    this.w.getLocal(this.maskV128 + half);
    this.w.simd(82);
  }

  getV4Lane(reg: number, lane: number): void {
    this.getV4(reg, lane >> 1);
    this.w.simd(33);
    this.w.op(lane & 1);
  }

  /** Builds a voice register from scalar code run once per lane. */
  setV4PerLane(reg: number, pushLane: (lane: number) => void): void {
    this.setV4(reg, (h) => {
      pushLane(h * 2);
      this.w.simd(20);
      if (h * 2 + 1 < this.lanes) {
        pushLane(h * 2 + 1);
        this.w.simd(34);
        this.w.op(1);
      }
    });
  }

  saveHalf(half: number): void {
    this.w.setLocal(this.tmpV128 + half);
  }

  getSavedHalf(half: number): void {
    this.w.getLocal(this.tmpV128 + half);
  }

  // Control flow and opaque calls -----------------------------------------------------------

  /** Forgets cached copies of shared registers after a solver may have rewritten them. */
  reloadShared(): void {
    const { s1, v4 } = this.ctx.code.memory;
    for (const r of this.loadedS1) if (s1.has(r)) this.loadedS1.delete(r);
    for (const r of this.loadedV4) if (v4.has(r)) this.loadedV4.delete(r);
  }

  beginIf(): void {
    this.w.op(0x04, 0x40);
    this.scopes.push({ s1: new Set(this.loadedS1), v4: new Set(this.loadedV4) });
  }

  beginElse(): void {
    this.w.op(0x05);
    const before = this.scopes.pop()!;
    this.scopes.push({ s1: this.loadedS1, v4: this.loadedV4 });
    this.loadedS1 = before.s1;
    this.loadedV4 = before.v4;
  }

  /** Only registers loaded on both paths are still valid after the branch. */
  endIf(): void {
    this.w.op(0x0b);
    const other = this.scopes.pop()!;
    this.loadedS1 = common(this.loadedS1, other.s1);
    this.loadedV4 = common(this.loadedV4, other.v4);
  }
}
