// Lowering of shared (one value per part) arithmetic to f64 instructions.

import {
  BINARY_ADD,
  BINARY_DIV,
  BINARY_MAX,
  BINARY_MIN,
  BINARY_MUL,
  BINARY_POW,
  BINARY_REM_EUCLID,
  BINARY_SUB,
  CMP_EQ,
  CMP_GE,
  CMP_GT,
  CMP_LE,
  CMP_LT,
  CMP_NE,
  TERNARY_CLAMP,
  TERNARY_FMA,
  TERNARY_LERP,
  UNARY_ABS,
  UNARY_FLOOR,
  UNARY_MOVE,
  UNARY_NEG,
  UNARY_ROUND,
  UNARY_SQRT,
} from "../ops";
import { MATH_IMPORTS } from "./imports";
import type { Push, SegmentEmitter } from "./segment";

const SELECT = 0x1b;
const EQ = 0x61;
const LT = 0x63;
const GT = 0x64;
const GE = 0x66;
const ADD = 0xa0;
const SUB = 0xa1;
const MUL = 0xa2;
const DIV = 0xa3;
const FLOOR = 0x9c;

type Unary = (e: SegmentEmitter, x: Push) => void;
type Binary = (e: SegmentEmitter, a: Push, b: Push) => void;
type Ternary = (e: SegmentEmitter, a: Push, b: Push, c: Push) => void;

const UNARY: Record<number, Unary> = {
  [UNARY_MOVE]: (_e, x) => x(),
  [UNARY_NEG]: (e, x) => {
    x();
    e.w.op(0x9a);
  },
  [UNARY_ABS]: (e, x) => {
    x();
    e.w.op(0x99);
  },
  // sqrt(x > 0 ? x : 0)
  [UNARY_SQRT]: (e, x) => {
    x();
    e.w.f64Const(0);
    x();
    e.w.f64Const(0);
    e.w.op(GT, SELECT, 0x9f);
  },
  [UNARY_FLOOR]: (e, x) => {
    x();
    e.w.op(FLOOR);
  },
  // Math.round: x - floor(x) >= 0.5 ? floor(x) + 1 : floor(x)
  [UNARY_ROUND]: (e, x) => {
    x();
    e.w.op(FLOOR);
    e.w.teeLocal(e.tmpF64);
    e.w.f64Const(1);
    e.w.op(ADD);
    e.w.getLocal(e.tmpF64);
    x();
    e.w.getLocal(e.tmpF64);
    e.w.op(SUB);
    e.w.f64Const(0.5);
    e.w.op(GE, SELECT);
  },
};

const arithmetic =
  (code: number): Binary =>
  (e, a, b) => {
    a();
    b();
    e.w.op(code);
  };

const pickWhere =
  (compare: number): Binary =>
  (e, a, b) => {
    a();
    b();
    a();
    b();
    e.w.op(compare, SELECT);
  };

const BINARY: Record<number, Binary> = {
  [BINARY_ADD]: arithmetic(ADD),
  [BINARY_SUB]: arithmetic(SUB),
  [BINARY_MUL]: arithmetic(MUL),
  // Division by zero yields zero.
  [BINARY_DIV]: (e, a, b) => {
    e.w.f64Const(0);
    a();
    b();
    e.w.op(DIV);
    b();
    e.w.f64Const(0);
    e.w.op(EQ, SELECT);
  },
  [BINARY_MIN]: pickWhere(LT),
  [BINARY_MAX]: pickWhere(GT),
  [BINARY_POW]: (e, a, b) => {
    a();
    b();
    e.callImport("dsp_pow");
  },
  // r = a - floor(a / b) * b, corrected into [0, b); zero when b is zero.
  [BINARY_REM_EUCLID]: (e, a, b) => {
    const { w, tmpF64 } = e;
    w.f64Const(0);
    w.f64Const(0);
    a();
    a();
    b();
    w.op(DIV, FLOOR);
    b();
    w.op(MUL, SUB);
    w.teeLocal(tmpF64);
    b();
    w.op(ADD);
    w.getLocal(tmpF64);
    w.getLocal(tmpF64);
    w.f64Const(0);
    w.op(LT, SELECT);
    w.getLocal(tmpF64);
    b();
    w.op(GE, SELECT);
    b();
    w.f64Const(0);
    w.op(EQ, SELECT);
  },
};

const TERNARY: Record<number, Ternary> = {
  [TERNARY_FMA]: (e, a, b, c) => {
    a();
    b();
    e.w.op(MUL);
    c();
    e.w.op(ADD);
  },
  [TERNARY_CLAMP]: (e, a, lo, hi) => {
    const { w, tmpF64 } = e;
    lo();
    a();
    a();
    lo();
    w.op(LT, SELECT);
    w.setLocal(tmpF64);
    hi();
    w.getLocal(tmpF64);
    w.getLocal(tmpF64);
    hi();
    w.op(GT, SELECT);
  },
  // Exact at both ends: t == 0 gives a, t == 1 gives b.
  [TERNARY_LERP]: (e, a, b, t) => {
    const { w } = e;
    a();
    b();
    a();
    b();
    a();
    w.op(SUB);
    t();
    w.op(MUL, ADD);
    t();
    w.f64Const(1);
    w.op(EQ, SELECT);
    t();
    w.f64Const(0);
    w.op(EQ, SELECT);
  },
};

const COMPARE: Record<number, number> = {
  [CMP_EQ]: EQ,
  [CMP_NE]: 0x62,
  [CMP_LT]: LT,
  [CMP_LE]: 0x65,
  [CMP_GT]: GT,
  [CMP_GE]: GE,
};

const reg =
  (e: SegmentEmitter, r: number): Push =>
  () =>
    e.getS1(r);

export function emitScalarUnary(e: SegmentEmitter, kind: number, op: readonly number[]): void {
  const lower = UNARY[kind];
  if (lower) lower(e, reg(e, op[1]));
  else {
    e.getS1(op[1]);
    e.callImport(MATH_IMPORTS[kind]);
  }
  e.setS1(op[2]);
}

export function emitScalarBinary(e: SegmentEmitter, kind: number, op: readonly number[]): void {
  BINARY[kind](e, reg(e, op[1]), reg(e, op[2]));
  e.setS1(op[3]);
}

export function emitScalarTernary(e: SegmentEmitter, kind: number, op: readonly number[]): void {
  TERNARY[kind](e, reg(e, op[1]), reg(e, op[2]), reg(e, op[3]));
  e.setS1(op[4]);
}

export function emitScalarSelect(e: SegmentEmitter, kind: number, op: readonly number[]): void {
  e.getS1(op[3]);
  e.getS1(op[4]);
  e.getS1(op[1]);
  e.getS1(op[2]);
  e.w.op(COMPARE[kind], SELECT);
  e.setS1(op[5]);
}
