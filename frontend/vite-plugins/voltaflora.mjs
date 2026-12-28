import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const VIRTUAL_WASM_ID = "virtual:dsp-kernel-wasm-b64";
const RESOLVED_WASM_ID = "\0" + VIRTUAL_WASM_ID;
const WASM_NAMESPACE = "voltaflora-wasm";
const WORKLET_SUFFIX = "?audio-worklet";
const DEV_PREFIX = "/@voltaflora-worklet/";

function readWasmBase64Module(wasmPath) {
  const b64 = readFileSync(wasmPath).toString("base64");
  return `export default ${JSON.stringify(b64)};`;
}

function esbuildWasmPlugin(wasmPath) {
  return {
    name: "voltaflora-esbuild-wasm-b64",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:dsp-kernel-wasm-b64$/ }, () => ({
        path: VIRTUAL_WASM_ID,
        namespace: WASM_NAMESPACE,
      }));
      builder.onLoad({ filter: /.*/, namespace: WASM_NAMESPACE }, () => ({
        contents: readWasmBase64Module(wasmPath),
        loader: "js",
      }));
    },
  };
}

async function bundleWorklet(entry, wasmPath, minify) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    minify,
    metafile: true,
    write: false,
    format: "esm",
    target: "es2022",
    platform: "browser",
    external: [],
    plugins: [esbuildWasmPlugin(wasmPath)],
  });
  return {
    code: result.outputFiles[0].text,
    inputs: Object.keys(result.metafile.inputs),
  };
}

function watchWorkletInputs(ctx, wasmPath, inputs) {
  ctx.addWatchFile(wasmPath);
  for (const input of inputs) {
    if (!input.startsWith(`${WASM_NAMESPACE}:`)) {
      ctx.addWatchFile(resolve(input));
    }
  }
}

export function voltaflora() {
  const wasmPath = fileURLToPath(new URL("../src/audio/wasm/dsp_kernel.wasm", import.meta.url));
  const served = new Map();
  let command = "serve";
  let library = false;

  return {
    name: "voltaflora",
    enforce: "pre",

    config() {
      return { optimizeDeps: { exclude: ["voltaflora"] } };
    },

    configResolved(resolved) {
      command = resolved.command;
      library = Boolean(resolved.build.lib);
    },

    async resolveId(source, importer) {
      if (source === VIRTUAL_WASM_ID) {
        return RESOLVED_WASM_ID;
      }
      if (!source.endsWith(WORKLET_SUFFIX)) {
        return null;
      }
      const target = source.slice(0, -WORKLET_SUFFIX.length);
      const resolved = await this.resolve(target, importer, { skipSelf: true });
      return resolved ? `${resolved.id}${WORKLET_SUFFIX}` : null;
    },

    async load(id) {
      if (id === RESOLVED_WASM_ID) {
        this.addWatchFile(wasmPath);
        return readWasmBase64Module(wasmPath);
      }
      if (!id.endsWith(WORKLET_SUFFIX)) {
        return null;
      }
      const entry = id.slice(0, -WORKLET_SUFFIX.length);
      const { code, inputs } = await bundleWorklet(entry, wasmPath, library);
      watchWorkletInputs(this, wasmPath, inputs);
      if (command === "build") {
        // Vite library builds inline assets. Keep the worklet portable too.
        if (library) {
          const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
          return `export default ${JSON.stringify(url)};`;
        }
        const ref = this.emitFile({
          type: "asset",
          name: "voltaflora-worklet.js",
          source: code,
        });
        return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
      }
      const digest = createHash("sha256").update(code).digest("hex").slice(0, 12);
      const url = `${DEV_PREFIX}${digest}.js`;
      served.set(url, code);
      return `export default ${JSON.stringify(url)};`;
    },

    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = request.url?.split("?")[0] ?? "";
        const code = served.get(url);
        if (!code) {
          next();
          return;
        }
        response.setHeader("Content-Type", "text/javascript");
        response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        response.end(code);
      });
    },
  };
}
