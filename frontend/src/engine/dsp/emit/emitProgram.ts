// Compiles a traced part into one WebAssembly module: a function per segment plus a `run` entry
// the kernel calls for each due segment. Solvers and transcendentals are calls back into the kernel.

import { SOLVER_OPCODE_BASE } from "../../../audio/wasmAbi";
import {
  S1_BINARY_BASE,
  S1_SELECT_BASE,
  S1_TERNARY_BASE,
  S1_UNARY_BASE,
  V4_BINARY_BASE,
  V4_SELECT_BASE,
  V4_TERNARY_BASE,
  V4_UNARY_BASE,
} from "../ops";
import {
  ENTRY_SIGNATURE,
  GLOBAL,
  globalNames,
  KERNEL_IMPORTS,
  SEGMENT_SIGNATURE,
  type Signature,
} from "./imports";
import type { ProgramCode, SegmentCode } from "./registers";
import {
  emitScalarBinary,
  emitScalarSelect,
  emitScalarTernary,
  emitScalarUnary,
} from "./scalarOps";
import { PARAM, type ProgramContext, SegmentEmitter } from "./segment";
import { STATE_OPS } from "./stateOps";
import { emitVoiceBinary, emitVoiceSelect, emitVoiceTernary, emitVoiceUnary } from "./voiceOps";
import { CodeWriter, I32 } from "./writer";

type Family = (e: SegmentEmitter, kind: number, op: readonly number[]) => void;

// Highest base first, so the first match owns the op.
const FAMILIES: ReadonlyArray<readonly [number, Family]> = [
  [S1_SELECT_BASE, emitScalarSelect],
  [S1_TERNARY_BASE, emitScalarTernary],
  [S1_BINARY_BASE, emitScalarBinary],
  [S1_UNARY_BASE, emitScalarUnary],
  [V4_SELECT_BASE, emitVoiceSelect],
  [V4_TERNARY_BASE, emitVoiceTernary],
  [V4_BINARY_BASE, emitVoiceBinary],
  [V4_UNARY_BASE, emitVoiceUnary],
];

function emitOp(e: SegmentEmitter, op: readonly number[]): void {
  const special = STATE_OPS[op[0]];
  if (special) {
    special(e, op);
    return;
  }
  const family = FAMILIES.find(([base]) => op[0] >= base);
  if (!family) throw new Error(`Unknown DSP op 0x${op[0].toString(16)}.`);
  family[1](e, op[0] - family[0], op);
}

function emitSolver(e: SegmentEmitter, solverIndex: number): void {
  e.w.getGlobal(GLOBAL.kernel);
  e.w.i32Const(e.index);
  e.w.i32Const(solverIndex);
  e.w.getLocal(PARAM.group);
  e.w.getLocal(PARAM.active);
  e.callImport("kernel_solve");
  e.reloadShared();
}

function emitSegment(ctx: ProgramContext, seg: SegmentCode, index: number): CodeWriter {
  const e = new SegmentEmitter(ctx, seg, index);
  let solvers = 0;
  for (const op of seg.ops) {
    if (op[0] >= SOLVER_OPCODE_BASE) emitSolver(e, solvers++);
    else emitOp(e, op);
  }
  return e.finish();
}

/** `run(segment, ...args)` forwards its arguments to the segment's function. */
function emitEntry(): CodeWriter {
  const body = new CodeWriter();
  body.u32(0);
  for (const param of [1, 2, 3, 4, 0]) body.getLocal(param);
  body.op(0x11, 0, 0, 0x0b);
  return body;
}

function writeSignature(out: CodeWriter, sig: Signature): void {
  out.op(0x60);
  out.u32(sig.params.length);
  out.op(...sig.params);
  out.u32(sig.results.length);
  out.op(...sig.results);
}

const FUNCREF = 0x70;
const IMPORT_INDEX = new Map(KERNEL_IMPORTS.map(([name], i) => [name, i]));

/** The bytes hold no addresses, so a program can be compiled on one thread and run on another. */
export function emitProgram(code: ProgramCode): Uint8Array<ArrayBuffer> {
  const ctx: ProgramContext = { code, imports: IMPORT_INDEX };
  const globals = globalNames(code.states.length);
  const count = code.segments.length;
  const signatures = [SEGMENT_SIGNATURE, ENTRY_SIGNATURE, ...KERNEL_IMPORTS.map(([, s]) => s)];
  const firstSegment = KERNEL_IMPORTS.length;
  const out = new CodeWriter();
  out.op(0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0);
  out.section(1, signatures.length, (s) => signatures.forEach((sig) => writeSignature(s, sig)));
  out.section(2, 1 + KERNEL_IMPORTS.length + globals.length, (s) => {
    const entry = (from: string, name: string) => {
      s.name(from);
      s.name(name);
    };
    entry("kernel", "memory");
    s.op(2, 0, 1);
    KERNEL_IMPORTS.forEach(([name], i) => {
      entry("kernel", name);
      s.op(0);
      s.u32(i + 2);
    });
    for (const name of globals) {
      entry("address", name);
      s.op(3, I32, 0);
    }
  });
  out.section(3, count + 1, (s) => {
    for (let i = 0; i < count; i++) s.u32(0);
    s.u32(1);
  });
  out.section(4, 1, (s) => {
    s.op(FUNCREF, 0);
    s.u32(count);
  });
  out.section(7, 1, (s) => {
    s.name("run");
    s.op(0);
    s.u32(firstSegment + count);
  });
  out.section(9, 1, (s) => {
    s.u32(0);
    s.i32Const(0);
    s.op(0x0b);
    s.u32(count);
    for (let i = 0; i < count; i++) s.u32(firstSegment + i);
  });
  out.section(10, count + 1, (s) => {
    code.segments.forEach((seg, i) => s.framed(emitSegment(ctx, seg, i)));
    s.framed(emitEntry());
  });
  return out.bytes.slice();
}
