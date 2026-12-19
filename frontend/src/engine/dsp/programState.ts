import {
  OP_NOISE_BIPOLAR_S1,
  OP_NOISE_BIPOLAR_V4,
  OP_STATE_INDEX_READ_S1,
  OP_STATE_INDEX_READ_V4,
  OP_STATE_INDEX_WRITE_S1,
  OP_STATE_READ_S1,
  OP_STATE_READ_V4,
  OP_STATE_WRITE_S1,
  OP_STATE_WRITE_V4,
} from "../../audio/wasmAbi";
import { fnv1a64 } from "./paramEncoding";
import type { ProgramBuilder } from "./program";
import type { StateEntry } from "./programSerialize";
import type { StateBuffer, StatePropertyAccessor, StateVar } from "./types";

export const SCALAR_ACCESSOR: StatePropertyAccessor = {
  get: (slice) => slice[0] ?? 0,
  set: (slice, v) => {
    if (slice.length > 0) slice[0] = Number(v);
  },
};

function normalizeInit(initial: number | ArrayLike<number>): ArrayLike<number> | undefined {
  if (typeof initial !== "number") return initial;
  return initial !== 0 ? [initial] : undefined;
}

function pushInitialConsts(
  consts: number[],
  activeLanes: number,
  poly: boolean,
  perLane: number,
  init?: ArrayLike<number>
): [number, number] {
  if (!init || init.length === 0) return [0, 0];
  const initOff = consts.length;
  const totalLanes = poly ? Math.ceil(activeLanes / 4) * 4 : 1;
  const totalLen = totalLanes * perLane;
  if (poly && init.length === totalLen) {
    for (let i = 0; i < totalLen; i++) consts.push(init[i]);
  } else {
    for (let lane = 0; lane < totalLanes; lane++) {
      for (let k = 0; k < perLane; k++) consts.push(init[k] ?? 0);
    }
  }
  return [initOff, totalLen];
}

export function createStateBuffer(
  b: ProgramBuilder,
  states: StateEntry[],
  consts: number[],
  nodeId: string,
  tag: string,
  poly: boolean,
  perLaneLen: number,
  initial?: ArrayLike<number>
): StateBuffer {
  const len = Math.max(1, perLaneLen | 0);
  const [keyLo, keyHi] = fnv1a64(`${b.partTag}:${nodeId}:${tag}:${poly ? "p" : "s"}:${len}`);
  const [initOff, initLen] = pushInitialConsts(consts, b.activeLanes, poly, len, initial);
  const slot = states.length;
  states.push({ keyLo, keyHi, isPoly: poly, stride: poly ? len * 4 : len, initOff, initLen });
  const readOp = poly ? OP_STATE_READ_V4 : OP_STATE_READ_S1;
  const writeOp = poly ? OP_STATE_WRITE_V4 : OP_STATE_WRITE_S1;
  return {
    slot,
    poly,
    perLaneLen: len,
    readScalar: (offset) => {
      const dst = b.allocReg(poly);
      if (b.currentPoly !== poly) {
        b.beginSampleSegment(poly, () => b.emitOp(readOp, slot, offset, dst));
      } else {
        b.emitOp(readOp, slot, offset, dst);
      }
      return b.makeExpr(poly, dst);
    },
    writeScalar: (offset, next) => {
      const emit = () => {
        const argExpr = typeof next === "number" ? b.constExpr(next, poly) : next;
        let reg: number;
        if (poly) reg = b.coerceArg(argExpr, true).reg;
        else reg = argExpr.poly ? b.emitExtractLane(argExpr, 0).reg : argExpr.reg;
        b.emitOp(writeOp, slot, offset, reg);
      };
      if (b.currentPoly !== poly) b.beginSampleSegment(poly, emit);
      else emit();
    },
    readAt: (idx, baseOff = 0, maxLen = len - baseOff) => {
      const idxE = b.coerceArg(idx, b.currentPoly);
      const dst = b.allocReg(idxE.poly);
      const op = idxE.poly ? OP_STATE_INDEX_READ_V4 : OP_STATE_INDEX_READ_S1;
      if (b.currentPoly !== idxE.poly) {
        b.beginSampleSegment(idxE.poly, () =>
          b.emitOp(op, slot, baseOff, Math.max(1, maxLen), idxE.reg, dst)
        );
      } else {
        b.emitOp(op, slot, baseOff, Math.max(1, maxLen), idxE.reg, dst);
      }
      return b.makeExpr(idxE.poly, dst);
    },
    writeAtShared: (idx, val, baseOff = 0, maxLen = len - baseOff) => {
      const emit = () => {
        const iExpr = typeof idx === "number" ? b.constExpr(idx, false) : idx;
        const vExpr = typeof val === "number" ? b.constExpr(val, false) : val;
        const iReg = iExpr.poly ? b.emitExtractLane(iExpr, 0).reg : iExpr.reg;
        const vReg = vExpr.poly ? b.emitExtractLane(vExpr, 0).reg : vExpr.reg;
        b.emitOp(OP_STATE_INDEX_WRITE_S1, slot, baseOff, Math.max(1, maxLen), iReg, vReg);
      };
      if (b.currentPoly) b.beginSampleSegment(false, emit);
      else emit();
    },
  };
}

export function createStateVar(
  b: ProgramBuilder,
  nodeId: string,
  tag: string,
  poly: boolean,
  initial: number | ArrayLike<number> = 0,
  bindProp: string | null = tag
): StateVar {
  const buf = b.allocStateBuffer(nodeId, tag, poly, 1, normalizeInit(initial));
  const noiseOp = poly ? OP_NOISE_BIPOLAR_V4 : OP_NOISE_BIPOLAR_S1;
  if (bindProp && !bindProp.startsWith("__")) b.bindStateProperty(nodeId, bindProp, buf);
  return {
    slot: buf.slot,
    offset: 0,
    poly,
    perLaneLen: 1,
    read: () => buf.readScalar(0),
    write: (next) => buf.writeScalar(0, next),
    noise: () => {
      const dst = b.allocReg(poly);
      b.emitOp(noiseOp, buf.slot, 0, dst);
      return b.makeExpr(poly, dst);
    },
  };
}
