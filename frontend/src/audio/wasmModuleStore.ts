import type { DspWasmExports } from "./wasmAbi";

let compiledModule: WebAssembly.Module | null = null;
let sharedExports: DspWasmExports | null = null;

interface NodeProcessLike {
  versions?: { node?: string };
  getBuiltinModule?: (id: string) => unknown;
}

interface NodeFsLike {
  readFileSync(path: URL | string): Uint8Array;
}

export function registerWasmModule(mod: WebAssembly.Module): void {
  if (compiledModule === mod) return;
  compiledModule = mod;
  sharedExports = null;
}

export function hasWasmModule(): boolean {
  return compiledModule !== null;
}

export function canInstantiateWasmSync(): boolean {
  if (!compiledModule) tryBootstrapNodeSync();
  return compiledModule !== null;
}

function tryBootstrapNodeSync(): void {
  if (compiledModule) return;
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  if (!proc?.versions?.node || typeof proc.getBuiltinModule !== "function") return;
  const fs = proc.getBuiltinModule("node:fs") as NodeFsLike | undefined;
  if (!fs) return;
  const bytes = fs.readFileSync(new URL("./wasm/dsp_kernel.wasm", import.meta.url));
  compiledModule = new WebAssembly.Module(bytes as BufferSource);
}

export function getSharedExports(): DspWasmExports {
  if (sharedExports) return sharedExports;
  if (!compiledModule) tryBootstrapNodeSync();
  if (!compiledModule) {
    throw new Error("DSP WASM hyperkernel module has not been preloaded yet.");
  }
  sharedExports = new WebAssembly.Instance(compiledModule, {}).exports as DspWasmExports;
  return sharedExports;
}

export interface ProgramCounts {
  params: number;
  mods: number;
  v4: number;
  s1: number;
  lanes?: number;
}

export function resolveProgramCounts(words: Uint32Array, counts?: ProgramCounts): ProgramCounts {
  if (counts) return counts;
  return {
    params: words[1] ?? 0,
    mods: words[2] ?? 0,
    v4: words[3] ?? 0,
    s1: words[4] ?? 0,
    lanes: words[5] ?? 4,
  };
}

export const EMPTY_F64 = new Float64Array(0);

export function sliceStreamView(
  buf: ArrayBufferLike,
  full: Float64Array | null,
  ptr: number,
  len: number
): Float64Array {
  if (full && len === full.length) return full;
  if (full && len < full.length) return full.subarray(0, len);
  return ptr ? new Float64Array(buf, ptr, len) : EMPTY_F64;
}
