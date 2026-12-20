// Lowering of persistent state access, noise, and transfers between shared and voice registers.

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
} from "../ops";
import { PARAM, type Push, type SegmentEmitter } from "./segment";

type Lower = (e: SegmentEmitter, op: readonly number[]) => void;

const cell = (e: SegmentEmitter, slot: number, offset: number) =>
  e.ctx.at.states[slot] + offset * 8;

/** Pushes an address inside the current group's section of a poly state slot. */
function pushGroupAddress(e: SegmentEmitter, slot: number, offset: number): void {
  e.w.i32Const(cell(e, slot, offset));
  if (e.lanes <= 4) return;
  e.w.getLocal(PARAM.group);
  e.w.i32Const(e.ctx.code.states[slot].stride * 8);
  e.w.op(0x6c, 0x6a);
}

const voiceStride = (e: SegmentEmitter, slot: number) => e.ctx.code.states[slot].stride >> 2;

function pushVoiceHalf(e: SegmentEmitter, slot: number, offset: number, half: number): void {
  const perLane = voiceStride(e, slot);
  pushGroupAddress(e, slot, offset + perLane * half * 2);
  if (perLane === 1) {
    e.w.v128Load();
    return;
  }
  e.w.f64Load();
  e.w.simd(20);
  if (half * 2 + 1 >= e.lanes) return;
  pushGroupAddress(e, slot, offset + perLane * (half * 2 + 1));
  e.w.f64Load();
  e.w.simd(34);
  e.w.op(1);
}

function storeVoiceHalf(e: SegmentEmitter, slot: number, offset: number, half: number): void {
  const perLane = voiceStride(e, slot);
  if (perLane === 1) {
    pushGroupAddress(e, slot, offset + half * 2);
    e.getSavedHalf(half);
    e.w.v128Store();
    return;
  }
  for (let lane = half * 2; lane < Math.min(e.lanes, half * 2 + 2); lane++) {
    pushGroupAddress(e, slot, offset + perLane * lane);
    e.getSavedHalf(half);
    e.w.simd(33);
    e.w.op(lane & 1);
    e.w.f64Store();
  }
}

const writeVoiceState: Lower = (e, [, slot, offset, src]) => {
  for (let h = 0; h < e.halves; h++) {
    e.keepIdle(
      h,
      () => pushVoiceHalf(e, slot, offset, h),
      () => e.getV4(src, h)
    );
    e.saveHalf(h);
    storeVoiceHalf(e, slot, offset, h);
  }
};

/** Pushes the address of table cell `floor(index)`, clamped to the table. */
function pushTableAddress(e: SegmentEmitter, op: readonly number[], index: Push): void {
  const { w, tmpI32 } = e;
  const [, slot, base, length] = op;
  const clampTo = (limit: number, compare: number) => {
    w.teeLocal(tmpI32);
    w.i32Const(limit);
    w.getLocal(tmpI32);
    w.i32Const(limit);
    w.op(compare, 0x1b);
  };
  index();
  w.op(0x9c, 0xfc, 2);
  clampTo(0, 0x4a);
  clampTo(length - 1, 0x48);
  w.i32Const(3);
  w.op(0x74);
  w.i32Const(cell(e, slot, base));
  w.op(0x6a);
}

export const STATE_OPS: Record<number, Lower> = {
  [OP_SPLAT_S1_TO_V4]: (e, [, src, dst]) =>
    e.setV4(dst, () => {
      e.getS1(src);
      e.w.simd(20);
    }),
  [OP_EXTRACT_LANE_TO_S1]: (e, [, src, lane, dst]) => {
    e.w.i32Const(e.laneAddress(src, lane));
    e.w.f64Load();
    e.setS1(dst);
  },
  [OP_REDUCE_V4_TO_S1]: (e, [, src, method, dst]) => {
    e.w.i32Const(e.ctx.at.kernel);
    e.w.i32Const(src);
    e.w.i32Const(method);
    e.callImport("kernel_reduce_voices");
    e.setS1(dst);
  },
  [OP_WRITE_LANE_FROM_S1]: (e, [, src, lane, dst]) => {
    e.w.i32Const(e.laneAddress(dst, lane));
    e.getS1(src);
    e.w.f64Store();
  },
  [OP_VOICE_INDEX_V4]: (e, [, dst]) =>
    e.setV4PerLane(dst, (lane) => {
      e.w.getLocal(PARAM.group);
      e.w.i32Const(4);
      e.w.op(0x6c);
      e.w.i32Const(lane);
      e.w.op(0x6a, 0xb7);
    }),
  [OP_IF_GT_S1]: (e, [, lhs, rhs]) => {
    e.getS1(lhs);
    e.getS1(rhs);
    e.w.op(0x64);
    e.beginIf();
  },
  [OP_ELSE]: (e) => e.beginElse(),
  [OP_END]: (e) => e.endIf(),
  [OP_STATE_READ_V4]: (e, [, slot, offset, dst]) =>
    e.setV4(dst, (h) => pushVoiceHalf(e, slot, offset, h)),
  [OP_STATE_WRITE_V4]: writeVoiceState,
  [OP_STATE_READ_S1]: (e, [, slot, offset, dst]) => {
    e.w.i32Const(cell(e, slot, offset));
    e.w.f64Load();
    e.setS1(dst);
  },
  [OP_STATE_WRITE_S1]: (e, [, slot, offset, src]) => {
    e.w.i32Const(cell(e, slot, offset));
    e.getS1(src);
    e.w.f64Store();
  },
  [OP_NOISE_BIPOLAR_V4]: (e, [, slot, offset, dst]) =>
    e.setV4PerLane(dst, (lane) => {
      const { w } = e;
      pushGroupAddress(e, slot, offset + lane);
      w.getLocal(PARAM.group);
      w.i32Const(4);
      w.op(0x6c);
      w.i32Const(lane);
      w.op(0x6a);
      // Sleeping voices keep their seed.
      w.getLocal(PARAM.active);
      w.i32Const(1 << lane);
      w.op(0x71);
      e.callImport("dsp_noise");
    }),
  [OP_NOISE_BIPOLAR_S1]: (e, [, slot, offset, dst]) => {
    e.w.i32Const(cell(e, slot, offset));
    e.w.i32Const(0);
    e.w.i32Const(1);
    e.callImport("dsp_noise");
    e.setS1(dst);
  },
  [OP_STATE_INDEX_READ_V4]: (e, op) =>
    e.setV4PerLane(op[5], (lane) => {
      pushTableAddress(e, op, () => e.getV4Lane(op[4], lane));
      e.w.f64Load();
    }),
  [OP_STATE_INDEX_READ_S1]: (e, op) => {
    pushTableAddress(e, op, () => e.getS1(op[4]));
    e.w.f64Load();
    e.setS1(op[5]);
  },
  [OP_STATE_INDEX_WRITE_S1]: (e, op) => {
    pushTableAddress(e, op, () => e.getS1(op[4]));
    e.getS1(op[5]);
    e.w.f64Store();
  },
};
