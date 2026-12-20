// Kernel functions callable from emitted code, with their WASM signatures.

import {
  UNARY_ATAN,
  UNARY_COS_RAD,
  UNARY_COS_TURNS,
  UNARY_EXP,
  UNARY_EXP2,
  UNARY_LN,
  UNARY_LOG10,
  UNARY_LOG2,
  UNARY_SIN_RAD,
  UNARY_SIN_TURNS,
  UNARY_TAN_HALF_PI,
  UNARY_TAN_RAD,
  UNARY_TANH,
} from "../ops";
import { F64, I32 } from "./writer";

/** Immutable i32 globals holding the kernel addresses a program is linked against. */
export const GLOBAL = { kernel: 0, regsS1: 1, regsV4: 2, firstState: 3 } as const;

export const globalNames = (states: number): string[] => [
  "kernel",
  "regsS1",
  "regsV4",
  ...Array.from({ length: states }, (_, slot) => `state${slot}`),
];

export interface Signature {
  readonly params: readonly number[];
  readonly results: readonly number[];
}

/** Segment body: (v4 base, group, idle bits, active bits). */
export const SEGMENT_SIGNATURE: Signature = { params: [I32, I32, I32, I32], results: [] };
/** Program entry: (segment, v4 base, group, idle bits, active bits). */
export const ENTRY_SIGNATURE: Signature = { params: [I32, I32, I32, I32, I32], results: [] };

const UNARY_SIGNATURE: Signature = { params: [F64], results: [F64] };

/** Transcendentals with no WASM instruction, by unary op kind. */
export const MATH_IMPORTS: Record<number, string> = {
  [UNARY_SIN_TURNS]: "dsp_sin_turns",
  [UNARY_COS_TURNS]: "dsp_cos_turns",
  [UNARY_SIN_RAD]: "dsp_sin_rad",
  [UNARY_COS_RAD]: "dsp_cos_rad",
  [UNARY_TAN_HALF_PI]: "dsp_tan_half_pi",
  [UNARY_TAN_RAD]: "dsp_tan_rad",
  [UNARY_ATAN]: "dsp_atan",
  [UNARY_TANH]: "dsp_tanh",
  [UNARY_EXP2]: "dsp_exp2",
  [UNARY_EXP]: "dsp_exp",
  [UNARY_LOG2]: "dsp_log2",
  [UNARY_LN]: "dsp_ln",
  [UNARY_LOG10]: "dsp_log10",
};

export const KERNEL_IMPORTS: ReadonlyArray<readonly [string, Signature]> = [
  ["kernel_solve", ENTRY_SIGNATURE],
  ["kernel_reduce_voices", { params: [I32, I32, I32], results: [F64] }],
  ["dsp_noise", { params: [I32, I32, I32], results: [F64] }],
  ["dsp_pow", { params: [F64, F64], results: [F64] }],
  ...Object.values(MATH_IMPORTS).map((name) => [name, UNARY_SIGNATURE] as const),
];
