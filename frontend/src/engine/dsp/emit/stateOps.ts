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
import { GLOBAL } from "./imports";
import { PARAM, type Push, type SegmentEmitter } from "./segment";

type Lower = (e: SegmentEmitter, op: readonly number[]) => void;

const stateGlobal = (slot: number) => GLOBAL.firstState + slot;

/** Pushes the address of the current group's section of a poly state slot. */
function pushGroupBase(e: SegmentEmitter, slot: number): void {
  e.w.getGlobal(stateGlobal(slot));
  if (e.lanes <= 4) return;
  e.w.getLocal(PARAM.group);
  e.w.i32Const(e.ctx.code.states[slot].stride * 8);
  e.w.op(0x6c, 0x6a);
}

const voiceStride = (e: SegmentEmitter, slot: number) => e.ctx.code.states[slot].stride >> 2;

function pushVoiceHalf(e: SegmentEmitter, slot: number, offset: number, half: number): void {
  const perLane = voiceStride(e, slot);
  const at = (lane: number) => (offset + perLane * lane) * 8;
  pushGroupBase(e, slot);
  if (perLane === 1) {
    e.w.v128Load(at(half * 2));
    return;
  }
  e.w.f64Load(at(half * 2));
  e.w.simd(20);
  if (half * 2 + 1 >= e.lanes) return;
  pushGroupBase(e, slot);
  e.w.f64Load(at(half * 2 + 1));
  e.w.simd(34);
  e.w.op(1);
}

function storeVoiceHalf(e: SegmentEmitter, slot: number, offset: number, half: number): void {
  const perLane = voiceStride(e, slot);
  const at = (lane: number) => (offset + perLane * lane) * 8;
  if (perLane === 1) {
    pushGroupBase(e, slot);
    e.getSavedHalf(half);
    e.w.v128Store(at(half * 2));
    return;
  }
  for (let lane = half * 2; lane < Math.min(e.lanes, half * 2 + 2); lane++) {
    pushGroupBase(e, slot);
    e.getSavedHalf(half);
    e.w.simd(33);
    e.w.op(lane & 1);
    e.w.f64Store(at(lane));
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

/** Pushes `base + floor(index) * 8`, clamped to the table; loads add the table's offset. */
function pushTableAddress(e: SegmentEmitter, op: readonly number[], index: Push): void {
  const { w, tmpI32 } = e;
  const [, slot, , length] = op;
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
  w.getGlobal(stateGlobal(slot));
  w.op(0x6a);
}

export const STATE_OPS: Record<number, Lower> = {
  [OP_SPLAT_S1_TO_V4]: (e, [, src, dst]) =>
    e.setV4(dst, () => {
      e.getS1(src);
      e.w.simd(20);
    }),
  [OP_EXTRACT_LANE_TO_S1]: (e, [, src, lane, dst]) => {
    e.w.getGlobal(GLOBAL.regsV4);
    e.w.f64Load(e.laneOffset(src, lane));
    e.setS1(dst);
  },
  [OP_REDUCE_V4_TO_S1]: (e, [, src, method, dst]) => {
    e.w.getGlobal(GLOBAL.kernel);
    e.w.i32Const(src);
    e.w.i32Const(method);
    e.callImport("kernel_reduce_voices");
    e.setS1(dst);
  },
  [OP_WRITE_LANE_FROM_S1]: (e, [, src, lane, dst]) => {
    e.w.getGlobal(GLOBAL.regsV4);
    e.getS1(src);
    e.w.f64Store(e.laneOffset(dst, lane));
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
    e.w.getGlobal(stateGlobal(slot));
    e.w.f64Load(offset * 8);
    e.setS1(dst);
  },
  [OP_STATE_WRITE_S1]: (e, [, slot, offset, src]) => {
    e.w.getGlobal(stateGlobal(slot));
    e.getS1(src);
    e.w.f64Store(offset * 8);
  },
  [OP_NOISE_BIPOLAR_V4]: (e, [, slot, offset, dst]) =>
    e.setV4PerLane(dst, (lane) => {
      const { w } = e;
      pushGroupBase(e, slot);
      w.i32Const((offset + lane) * 8);
      w.op(0x6a);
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
    e.w.getGlobal(stateGlobal(slot));
    e.w.i32Const(offset * 8);
    e.w.op(0x6a);
    e.w.i32Const(0);
    e.w.i32Const(1);
    e.callImport("dsp_noise");
    e.setS1(dst);
  },
  [OP_STATE_INDEX_READ_V4]: (e, op) =>
    e.setV4PerLane(op[5], (lane) => {
      pushTableAddress(e, op, () => e.getV4Lane(op[4], lane));
      e.w.f64Load(op[2] * 8);
    }),
  [OP_STATE_INDEX_READ_S1]: (e, op) => {
    pushTableAddress(e, op, () => e.getS1(op[4]));
    e.w.f64Load(op[2] * 8);
    e.setS1(op[5]);
  },
  [OP_STATE_INDEX_WRITE_S1]: (e, op) => {
    pushTableAddress(e, op, () => e.getS1(op[4]));
    e.getS1(op[5]);
    e.w.f64Store(op[2] * 8);
  },
};
