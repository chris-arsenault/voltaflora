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

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LUT = new Uint8Array(128);
for (let i = 0; i < B64_ALPHABET.length; i++) B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;

function countBase64Padding(b64: string): number {
  if (b64.endsWith("==")) return 2;
  return b64.endsWith("=") ? 1 : 0;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const cleanLen = b64.length - countBase64Padding(b64);
  const outLen = Math.floor((cleanLen * 3) / 4);
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i)];
    const b = B64_LUT[b64.charCodeAt(i + 1)];
    const c = i + 2 < cleanLen ? B64_LUT[b64.charCodeAt(i + 2)] : 0;
    const d = i + 3 < cleanLen ? B64_LUT[b64.charCodeAt(i + 3)] : 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    out[p++] = (triple >> 16) & 0xff;
    if (p < outLen) out[p++] = (triple >> 8) & 0xff;
    if (p < outLen) out[p++] = triple & 0xff;
  }
  return out;
}

export function registerWasmModule(mod: WebAssembly.Module): void {
  if (compiledModule === mod) return;
  compiledModule = mod;
  sharedExports = null;
}

export function registerWasmBase64Fallback(base64: string): void {
  if (compiledModule) return;
  const bytes = decodeBase64ToBytes(base64);
  compiledModule = new WebAssembly.Module(bytes as BufferSource);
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
