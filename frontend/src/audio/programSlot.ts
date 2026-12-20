// Installs emitted part programs into the shared kernel's function table.

import { emitProgram } from "../engine/dsp/emit/emitProgram";
import type { ProgramCode } from "../engine/dsp/emit/registers";
import type { DspWasmExports } from "./wasmAbi";

const freeSlots = new WeakMap<DspWasmExports, number[]>();

/** One table entry owned by a kernel instance and reused for each program it loads. */
export class ProgramSlot {
  private index = -1;

  constructor(
    private readonly exports: DspWasmExports,
    private readonly kernel: number
  ) {}

  /** Compiles `code` against the kernel's current register and state addresses. */
  install(code: ProgramCode): void {
    const ex = this.exports;
    const bytes = emitProgram(code, {
      kernel: this.kernel,
      regsS1: ex.kernel_regs_s1_ptr(this.kernel) >>> 0,
      regsV4: ex.kernel_regs_v4_ptr(this.kernel) >>> 0,
      states: code.states.map((_, slot) => ex.kernel_state_slot_ptr(this.kernel, slot) >>> 0),
    });
    const imports = { kernel: ex as unknown as WebAssembly.ModuleImports };
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), imports);
    const table = ex.__indirect_function_table;
    if (this.index < 0) this.index = freeSlots.get(ex)?.pop() ?? table.grow(1);
    table.set(this.index, instance.exports.run);
    ex.kernel_set_program(this.kernel, this.index);
  }

  release(): void {
    if (this.index < 0) return;
    this.exports.__indirect_function_table.set(this.index, null);
    const free = freeSlots.get(this.exports) ?? [];
    free.push(this.index);
    freeSlots.set(this.exports, free);
    this.index = -1;
  }
}
