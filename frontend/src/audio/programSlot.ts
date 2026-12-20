// Installs emitted part programs into the shared kernel's function table.

import { globalNames } from "../engine/dsp/emit/imports";
import type { DspWasmExports } from "./wasmAbi";

const freeSlots = new WeakMap<DspWasmExports, number[]>();

/** One table entry owned by a kernel instance and reused for each program it loads. */
export class ProgramSlot {
  private index = -1;

  constructor(
    private readonly exports: DspWasmExports,
    private readonly kernel: number
  ) {}

  /** Links emitted `wasm` against the kernel's current register and state addresses. */
  install(wasm: Uint8Array<ArrayBuffer>, stateCount: number): void {
    const ex = this.exports;
    const addresses = [
      this.kernel,
      ex.kernel_regs_s1_ptr(this.kernel),
      ex.kernel_regs_v4_ptr(this.kernel),
    ];
    for (let slot = 0; slot < stateCount; slot++) {
      addresses.push(ex.kernel_state_slot_ptr(this.kernel, slot));
    }
    const address = Object.fromEntries(globalNames(stateCount).map((n, i) => [n, addresses[i]]));
    const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
      kernel: ex as unknown as WebAssembly.ModuleImports,
      address,
    });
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
