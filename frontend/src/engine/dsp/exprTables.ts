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
  UNARY_ATAN,
  UNARY_COS_RAD,
  UNARY_COS_TURNS,
  UNARY_EXP,
  UNARY_EXP2,
  UNARY_FLOOR,
  UNARY_LN,
  UNARY_LOG10,
  UNARY_LOG2,
  UNARY_NEG,
  UNARY_ROUND,
  UNARY_SIN_RAD,
  UNARY_SIN_TURNS,
  UNARY_SQRT,
  UNARY_TAN_HALF_PI,
  UNARY_TAN_RAD,
  UNARY_TANH,
} from "../../audio/wasmAbi";
import type { ProgramBuilder } from "./program";
import type { Expr } from "./types";

export const TWO_CHAR_OPS = new Set(["**", "<=", ">=", "==", "!="]);
export const SINGLE_OPS = new Set(["+", "-", "*", "/", "%", "<", ">", "?", ":", "(", ")", ","]);

export const CMP_CODES: Record<string, number> = {
  "==": CMP_EQ,
  "!=": CMP_NE,
  "<": CMP_LT,
  "<=": CMP_LE,
  ">": CMP_GT,
  ">=": CMP_GE,
};

export const BIN_PRECEDENCE: Record<string, [number, number]> = {
  "==": [10, 11],
  "!=": [10, 11],
  "<": [10, 11],
  "<=": [10, 11],
  ">": [10, 11],
  ">=": [10, 11],
  "+": [20, 21],
  "-": [20, 21],
  "*": [30, 31],
  "/": [30, 31],
  "%": [30, 31],
  "**": [41, 40],
};

export const UNARY_CALLS: Record<string, [number, (x: number) => number]> = {
  abs: [UNARY_ABS, Math.abs],
  sqrt: [UNARY_SQRT, Math.sqrt],
  floor: [UNARY_FLOOR, Math.floor],
  round: [UNARY_ROUND, Math.round],
  sin: [UNARY_SIN_RAD, Math.sin],
  cos: [UNARY_COS_RAD, Math.cos],
  sinTurns: [UNARY_SIN_TURNS, (x) => Math.sin(x * Math.PI * 2)],
  cosTurns: [UNARY_COS_TURNS, (x) => Math.cos(x * Math.PI * 2)],
  tan: [UNARY_TAN_RAD, Math.tan],
  tanHalfPi: [UNARY_TAN_HALF_PI, (x) => Math.tan(x * Math.PI)],
  atan: [UNARY_ATAN, Math.atan],
  tanh: [UNARY_TANH, Math.tanh],
  exp: [UNARY_EXP, Math.exp],
  exp2: [UNARY_EXP2, (x) => 2 ** x],
  log2: [UNARY_LOG2, Math.log2],
  ln: [UNARY_LN, Math.log],
  log: [UNARY_LN, Math.log],
  log10: [UNARY_LOG10, Math.log10],
};

export const BINARY_CALL_ALIASES: Record<string, string> = {
  min: "min",
  max: "max",
  pow: "**",
  mod: "%",
};

export const TERNARY_CALL_CODES: Record<string, number> = {
  fma: TERNARY_FMA,
  clamp: TERNARY_CLAMP,
  lerp: TERNARY_LERP,
};

export const CONSTANTS: Record<string, number> = {
  PI: Math.PI,
  TAU: Math.PI * 2,
};

export const FOLD_BINARY: Record<string, (a: number, b: number) => number> = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => (b === 0 ? 0 : a / b),
  "%": (a, b) => (b === 0 ? 0 : a - Math.floor(a / b) * b),
  "**": (a, b) => a ** b,
  min: Math.min,
  max: Math.max,
};

export const BINARY_OPCODES: Record<string, number> = {
  "+": BINARY_ADD,
  "-": BINARY_SUB,
  "*": BINARY_MUL,
  "/": BINARY_DIV,
  "%": BINARY_REM_EUCLID,
  "**": BINARY_POW,
  min: BINARY_MIN,
  max: BINARY_MAX,
};

export function evalConstCmp(cmp: number, a: number, b: number): boolean {
  if (cmp === CMP_EQ) return a === b;
  if (cmp === CMP_NE) return a !== b;
  if (cmp === CMP_LT) return a < b;
  if (cmp === CMP_LE) return a <= b;
  if (cmp === CMP_GT) return a > b;
  return a >= b;
}

type IdentityRule = (b: ProgramBuilder, l: number | Expr, r: number | Expr) => number | Expr | null;

const IDENTITY_RULES: Record<string, IdentityRule> = {
  "+": (_b, l, r) => {
    if (l === 0) return r;
    return r === 0 ? l : null;
  },
  "-": (b, l, r) => {
    if (r === 0) return l;
    if (l !== 0) return null;
    return typeof r === "number" ? -r : b.emitUnary(UNARY_NEG, r);
  },
  "*": (_b, l, r) => {
    if (l === 0 || r === 0) return 0;
    if (l === 1) return r;
    return r === 1 ? l : null;
  },
  "/": (_b, l, r) => {
    if (l === 0) return 0;
    return r === 1 ? l : null;
  },
};

export function simplifyBinaryIdentity(
  b: ProgramBuilder,
  op: string,
  l: number | Expr,
  r: number | Expr
): number | Expr | null {
  const rule = IDENTITY_RULES[op];
  return rule ? rule(b, l, r) : null;
}
