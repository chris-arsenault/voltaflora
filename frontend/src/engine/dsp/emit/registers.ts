// Decides which traced registers stay in WASM locals and which must be visible in kernel memory.

import {
  OP_ELSE,
  OP_END,
  OP_EXTRACT_LANE_TO_S1,
  OP_IF_GT_S1,
  OP_NOISE_BIPOLAR_S1,
  OP_NOISE_BIPOLAR_V4,
  OP_REDUCE_V4_TO_S1,
  OP_SPLAT_S1_TO_V4,
  OP_STATE_INDEX_READ_S1,
  OP_STATE_INDEX_READ_V4,
  OP_STATE_INDEX_WRITE_S1,
  OP_STATE_READ_S1,
  OP_STATE_READ_V4,
  OP_STATE_WRITE_S1,
  OP_STATE_WRITE_V4,
  OP_VOICE_INDEX_V4,
  OP_WRITE_LANE_FROM_S1,
  S1_UNARY_BASE,
} from "../ops";
import { SOLVER_OPCODE_BASE } from "../../../audio/wasmAbi";

export interface SegmentCode {
  readonly kind: number;
  readonly poly: boolean;
  readonly ops: readonly number[][];
}

/** Everything the emitter needs from a traced program; plain data with no kernel addresses. */
export interface ProgramCode {
  readonly activeLanes: number;
  readonly numV4: number;
  readonly segments: readonly SegmentCode[];
  readonly states: ReadonlyArray<{ readonly isPoly: boolean; readonly stride: number }>;
  readonly constS1: ReadonlyMap<number, number>;
  readonly constV4: ReadonlyMap<number, number>;
  /** Registers kept in kernel memory because something outside one segment can see them. */
  readonly memory: RegisterSets;
}

export interface RegisterSets {
  readonly s1: Set<number>;
  readonly v4: Set<number>;
}

interface Operands {
  readonly s1?: readonly number[];
  readonly v4?: readonly number[];
  /** V4 register operands that are always accessed through kernel memory. */
  readonly memoryV4?: readonly number[];
}

// Word positions of register operands for ops that are not plain register arithmetic.
const OPERAND_WORDS: Record<number, Operands> = {
  [OP_SPLAT_S1_TO_V4]: { s1: [1], v4: [2] },
  [OP_EXTRACT_LANE_TO_S1]: { memoryV4: [1], s1: [3] },
  [OP_REDUCE_V4_TO_S1]: { memoryV4: [1], s1: [3] },
  [OP_WRITE_LANE_FROM_S1]: { s1: [1], memoryV4: [3] },
  [OP_VOICE_INDEX_V4]: { v4: [1] },
  [OP_IF_GT_S1]: { s1: [1, 2] },
  [OP_ELSE]: {},
  [OP_END]: {},
  [OP_STATE_READ_V4]: { v4: [3] },
  [OP_STATE_WRITE_V4]: { v4: [3] },
  [OP_STATE_READ_S1]: { s1: [3] },
  [OP_STATE_WRITE_S1]: { s1: [3] },
  [OP_NOISE_BIPOLAR_V4]: { v4: [3] },
  [OP_NOISE_BIPOLAR_S1]: { s1: [3] },
  [OP_STATE_INDEX_READ_V4]: { v4: [4, 5] },
  [OP_STATE_INDEX_READ_S1]: { s1: [4, 5] },
  [OP_STATE_INDEX_WRITE_S1]: { s1: [4, 5] },
};

const pick = (op: readonly number[], words: readonly number[] = []): number[] =>
  words.map((w) => op[w]);

/** Resolves the register operands of an arithmetic, transfer or state op. */
export function registersOf(op: readonly number[]): Required<Operands> {
  const special = OPERAND_WORDS[op[0]];
  if (special) {
    return {
      s1: pick(op, special.s1),
      v4: pick(op, special.v4),
      memoryV4: pick(op, special.memoryV4),
    };
  }
  const words = op.slice(1);
  const scalar = op[0] >= S1_UNARY_BASE;
  return { s1: scalar ? words : [], v4: scalar ? [] : words, memoryV4: [] };
}

function addAll(target: Set<number>, values: readonly number[]): void {
  for (const v of values) target.add(v);
}

/** Adds registers shared between segments or with solvers to those the kernel and host use. */
export function memoryRegisters(
  segments: readonly SegmentCode[],
  host: RegisterSets
): RegisterSets {
  const { s1, v4 } = host;
  const firstS1 = new Map<number, number>();
  const firstV4 = new Map<number, number>();
  const visit = (reg: number, seg: number, first: Map<number, number>, memory: Set<number>) => {
    const owner = first.get(reg);
    if (owner === undefined) first.set(reg, seg);
    else if (owner !== seg) memory.add(reg);
  };
  segments.forEach((seg, i) => {
    for (const op of seg.ops) {
      if (op[0] >= SOLVER_OPCODE_BASE) {
        // Solver words mix registers with literals, so every word counts as both kinds.
        addAll(s1, op.slice(1));
        addAll(v4, op.slice(1));
        continue;
      }
      const regs = registersOf(op);
      addAll(v4, regs.memoryV4);
      for (const r of regs.s1) visit(r, i, firstS1, s1);
      for (const r of regs.v4) visit(r, i, firstV4, v4);
    }
  });
  return { s1, v4 };
}
