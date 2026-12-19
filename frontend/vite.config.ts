import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { threadId } from "node:worker_threads";
import { olos } from "olos/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const VIRTUAL_WASM_ID = "virtual:dsp-kernel-wasm-b64";
const RESOLVED_WASM_ID = "\0" + VIRTUAL_WASM_ID;

function dspWasmBase64Plugin(): Plugin {
  const wasmPath = fileURLToPath(new URL("./src/audio/wasm/dsp_kernel.wasm", import.meta.url));
  return {
    name: "voltaflora-dsp-wasm-b64",
    resolveId(id) {
      if (id === VIRTUAL_WASM_ID) return RESOLVED_WASM_ID;
    },
    load(id) {
      if (id === RESOLVED_WASM_ID) {
        return `export default ${JSON.stringify(readFileSync(wasmPath).toString("base64"))};`;
      }
    },
  };
}

export default defineConfig({
  cacheDir: process.env.VITEST
    ? `node_modules/.vite-${process.pid}-${threadId}`
    : "node_modules/.vite",
  plugins: [dspWasmBase64Plugin(), olos(), react()],
  server: { port: 8000, strictPort: true, watch: { ignored: ["**/coverage/**"] } },
  worker: { format: "es", plugins: () => [dspWasmBase64Plugin()] },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith("/samples/banks.json")) return "sample-zones";
        },
      },
    },
  },
  test: {
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    exclude: ["tests/browser/**"],
    testTimeout: 120000,
    coverage: { reporter: ["text-summary", "lcov"] },
  },
});
