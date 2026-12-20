// Owns a convolver's impulse response on the rendering thread and rebuilds it as its knobs move.

import {
  allocateDynamicSlabId,
  releaseDynamicSlab,
  updateDynamicSlab,
} from "../audio/slabRegistry";
import type { BlockHook } from "../engine/dsp/types";
import { clamp } from "../engine/values";
import { synthStereoConvolverIr } from "./convolverIr";

export interface ConvolverTask {
  readonly kind: "convolver";
  readonly nodeId: string;
  readonly slabReg: number;
  readonly space: number;
  readonly size: number;
  readonly damp: number;
}

const slabCleanup =
  typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<number>((slabId) => releaseDynamicSlab(slabId))
    : null;

/** One node's impulse response, kept across recompiles so cable edits do not resynthesize it. */
export class ImpulseResponse {
  readonly slabId = allocateDynamicSlabId();
  private space = -1;
  private size = -1;
  private damp = -1;
  private cooldown = 0;

  constructor() {
    slabCleanup?.register(this, this.slabId);
  }

  update(space: number, size: number, damp: number, sr: number, frames: number): void {
    const dirty =
      space !== this.space ||
      Math.abs(size - this.size) > 0.015 ||
      Math.abs(damp - this.damp) > 0.015;
    if (!dirty || this.cooldown > 0) {
      this.cooldown = Math.max(0, this.cooldown - frames);
      return;
    }
    this.space = space;
    this.size = size;
    this.damp = damp;
    updateDynamicSlab(this.slabId, synthStereoConvolverIr(space, size, damp, sr));
    this.cooldown = Math.round(sr * 0.06);
  }
}

export function startConvolverTask(task: ConvolverTask, ir: ImpulseResponse): BlockHook {
  return ({ kernel, sr, frames }) => {
    const actual = kernel.actualParamsView();
    const space = Math.round(clamp(actual[task.space], 0, 5));
    ir.update(space, clamp(actual[task.size], 0, 1), clamp(actual[task.damp], 0, 1), sr, frames);
    kernel.regsS1View()[task.slabReg] = ir.slabId;
  };
}
