// Work a program needs on the rendering thread before each block. Programs carry it as plain data.

import {
  type ConvolverTask,
  ImpulseResponse,
  startConvolverTask,
} from "../../modules/convolverTask";
import { type SamplerTask, startSamplerTask } from "../../modules/samplerTask";
import type { ModuleNode } from "../model";
import type { BlockHook } from "./types";

/** Refreshes a sequencer table, whose cells otherwise survive a recompile. */
interface TableTask {
  readonly kind: "table";
  readonly slot: number;
  readonly values: Float64Array;
}

export type BlockTask = TableTask | SamplerTask | ConvolverTask;

function startTableTask(task: TableTask): BlockHook {
  let written = false;
  return ({ kernel }) => {
    if (written) return;
    written = true;
    const cells = kernel.stateSlotView(task.slot);
    cells.set(task.values.subarray(0, cells.length));
  };
}

/** Rendering-thread work for one loaded program. */
export class BlockTasks {
  private hooks: BlockHook[] = [];
  private impulses = new Map<string, ImpulseResponse>();

  start(tasks: readonly BlockTask[], nodes: readonly ModuleNode[]): void {
    const previous = this.impulses;
    this.impulses = new Map();
    this.hooks = tasks.map((task) => {
      if (task.kind === "table") return startTableTask(task);
      if (task.kind === "convolver") {
        const ir = previous.get(task.nodeId) ?? new ImpulseResponse();
        this.impulses.set(task.nodeId, ir);
        return startConvolverTask(task, ir);
      }
      const node = nodes.find((n) => n.id === task.nodeId);
      if (!node) throw new Error(`Sampler ${task.nodeId} is missing from its patch.`);
      return startSamplerTask(task, node);
    });
  }

  run: BlockHook = (ctx) => {
    for (const hook of this.hooks) hook(ctx);
  };
}
