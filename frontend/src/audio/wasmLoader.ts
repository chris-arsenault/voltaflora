// Browser main-thread async loader for dsp_kernel.wasm.
// Never imported inside AudioWorkletGlobalScope; passes compiled WebAssembly.Module
// into AudioWorkletNode processorOptions and caches it for offline main-thread renders.

import wasmUrl from "./wasm/dsp_kernel.wasm?url";
import { hasWasmModule, registerWasmModule } from "./wasmInstance";

let pendingModule: Promise<WebAssembly.Module> | null = null;
let cachedModule: WebAssembly.Module | null = null;

async function compileFromNetwork(url: string): Promise<WebAssembly.Module> {
  if (typeof WebAssembly.compileStreaming === "function") {
    try {
      return await WebAssembly.compileStreaming(fetch(url));
    } catch {
      // Fallback when static dev/proxy servers serve .wasm without application/wasm MIME.
    }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch DSP hyperkernel (${res.status})`);
  return WebAssembly.compile(await res.arrayBuffer());
}

export function preloadWasmKernel(): Promise<WebAssembly.Module> {
  if (cachedModule) return Promise.resolve(cachedModule);
  if (pendingModule) return pendingModule;
  pendingModule = compileFromNetwork(wasmUrl)
    .then((mod) => {
      cachedModule = mod;
      registerWasmModule(mod);
      return mod;
    })
    .catch((err) => {
      pendingModule = null;
      throw err;
    });
  return pendingModule;
}

export function ensureWasmReadySyncOrPreload(): void {
  if (hasWasmModule()) return;
  if (typeof window !== "undefined" && typeof fetch === "function") {
    void preloadWasmKernel().catch(() => {});
  }
}
