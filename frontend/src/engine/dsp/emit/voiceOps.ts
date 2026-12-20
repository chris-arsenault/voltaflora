// Lowering of per-voice arithmetic to f64x2 SIMD instructions, one half register at a time.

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

const EQ = 71;
const GE = 76;
const ANDNOT = 79;
const BITSELECT = 82;
const FLOOR = 117;
const ADD = 240;
const SUB = 241;
const MUL = 242;
const DIV = 243;
const PMIN = 246;
const PMAX = 247;

type Unary = (e: SegmentEmitter, x: Push, half: number) => void;
type Binary = (e: SegmentEmitter, a: Push, b: Push) => void;
type Ternary = (e: SegmentEmitter, a: Push, b: Push, c: Push) => void;

const simple =
  (code: number): Unary =>
  (e, x) => {
    x();
    e.w.simd(code);
  };

const UNARY: Record<number, Unary> = {
  [UNARY_MOVE]: (_e, x) => x(),
  [UNARY_NEG]: simple(237),
  [UNARY_ABS]: simple(236),
  [UNARY_SQRT]: (e, x) => {
    e.w.v128Const(0);
    x();
    e.w.simd(PMAX);
    e.w.simd(239);
  },
  [UNARY_FLOOR]: simple(FLOOR),
  [UNARY_ROUND]: (e, x, half) => {
    x();
    e.w.simd(FLOOR);
    e.saveHalf(half);
    e.getSavedHalf(half);
    e.w.v128Const(1);
    e.w.simd(ADD);
    e.getSavedHalf(half);
    x();
    e.getSavedHalf(half);
    e.w.simd(SUB);
    e.w.v128Const(0.5);
    e.w.simd(GE);
    e.w.simd(BITSELECT);
  },
};

const arithmetic =
  (code: number): Binary =>
  (e, a, b) => {
    a();
    b();
    e.w.simd(code);
  };

/** Clears lanes where `divisor` is zero from the value on the stack. */
function zeroWhereZero(e: SegmentEmitter, divisor: Push): void {
  divisor();
  e.w.v128Const(0);
  e.w.simd(EQ);
  e.w.simd(ANDNOT);
}

const BINARY: Record<number, Binary> = {
  [BINARY_ADD]: arithmetic(ADD),
  [BINARY_SUB]: arithmetic(SUB),
  [BINARY_MUL]: arithmetic(MUL),
  [BINARY_DIV]: (e, a, b) => {
    a();
    b();
    e.w.simd(DIV);
    zeroWhereZero(e, b);
  },
  // pmin(b, a) is a < b ? a : b, matching the scalar path for NaN.
  [BINARY_MIN]: (e, a, b) => arithmetic(PMIN)(e, b, a),
  [BINARY_MAX]: (e, a, b) => arithmetic(PMAX)(e, b, a),
  [BINARY_REM_EUCLID]: (e, a, b) => {
    a();
    a();
    b();
    e.w.simd(DIV);
    e.w.simd(FLOOR);
    b();
    e.w.simd(MUL);
    e.w.simd(SUB);
    zeroWhereZero(e, b);
  },
};

/** Replaces the value under `replacement` where `t` equals `at`. */
function selectWhere(e: SegmentEmitter, t: Push, at: number): void {
  t();
  e.w.v128Const(at);
  e.w.simd(EQ);
  e.w.simd(BITSELECT);
}

const TERNARY: Record<number, Ternary> = {
  [TERNARY_FMA]: (e, a, b, c) => {
    a();
    b();
    e.w.simd(MUL);
    c();
    e.w.simd(ADD);
  },
  [TERNARY_CLAMP]: (e, a, lo, hi) => {
    hi();
    lo();
    a();
    e.w.simd(PMAX);
    e.w.simd(PMIN);
  },
  [TERNARY_LERP]: (e, a, b, t) => {
    a();
    b();
    a();
    b();
    a();
    e.w.simd(SUB);
    t();
    e.w.simd(MUL);
    e.w.simd(ADD);
    selectWhere(e, t, 1);
    selectWhere(e, t, 0);
  },
};

const COMPARE: Record<number, number> = {
  [CMP_EQ]: EQ,
  [CMP_NE]: 72,
  [CMP_LT]: 73,
  [CMP_LE]: 75,
  [CMP_GT]: 74,
  [CMP_GE]: GE,
};

const reg =
  (e: SegmentEmitter, r: number, half: number): Push =>
  () =>
    e.getV4(r, half);

export function emitVoiceUnary(e: SegmentEmitter, kind: number, op: readonly number[]): void {
  const lower = UNARY[kind];
  if (lower) {
    e.setV4(op[2], (h) => lower(e, reg(e, op[1], h), h));
    return;
  }
  e.setV4PerLane(op[2], (lane) => {
    e.getV4Lane(op[1], lane);
    e.callImport(MATH_IMPORTS[kind]);
  });
}

export function emitVoiceBinary(e: SegmentEmitter, kind: number, op: readonly number[]): void {
  if (kind === BINARY_POW) {
    e.setV4PerLane(op[3], (lane) => {
      e.getV4Lane(op[1], lane);
      e.getV4Lane(op[2], lane);
      e.callImport("dsp_pow");
    });
    return;
  }
  e.setV4(op[3], (h) => BINARY[kind](e, reg(e, op[1], h), reg(e, op[2], h)));
}

export function emitVoiceTernary(e: SegmentEmitter, kind: number, op: readonly number[]): void {
  e.setV4(op[4], (h) => TERNARY[kind](e, reg(e, op[1], h), reg(e, op[2], h), reg(e, op[3], h)));
}

export function emitVoiceSelect(e: SegmentEmitter, kind: number, op: readonly number[]): void {
  e.setV4(op[5], (h) => {
    e.getV4(op[3], h);
    e.getV4(op[4], h);
    e.getV4(op[1], h);
    e.getV4(op[2], h);
    e.w.simd(COMPARE[kind]);
    e.w.simd(BITSELECT);
  });
}
