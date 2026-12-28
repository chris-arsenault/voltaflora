import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { build, type Plugin } from "esbuild";

const OUT_DIR = "dist/engine/v1";
const WASM_SRC = "src/audio/wasm/dsp_kernel.wasm";
const TYPES_SRC = "src/engine/synthTypes.ts";

function shortHash(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 8);
}

function workletWasmStubPlugin(): Plugin {
  return {
    name: "voltaflora-engine-worklet-wasm-stub",
    setup(b) {
      b.onResolve({ filter: /^virtual:dsp-kernel-wasm-b64$/ }, (args) => ({
        path: args.path,
        namespace: "vf-stub",
      }));
      b.onLoad({ filter: /.*/, namespace: "vf-stub" }, () => ({
        contents: 'export default "";',
        loader: "js",
      }));
    },
  };
}

function engineAssetUrlsPlugin(workletFile: string, wasmFile: string): Plugin {
  return {
    name: "voltaflora-engine-asset-urls",
    setup(b) {
      b.onResolve({ filter: /\?audio-worklet$/ }, () => ({
        path: "worklet-url",
        namespace: "vf-asset-url",
      }));
      b.onResolve({ filter: /dsp_kernel\.wasm\?url$/ }, () => ({
        path: "wasm-url",
        namespace: "vf-asset-url",
      }));
      b.onLoad({ filter: /.*/, namespace: "vf-asset-url" }, (args) => {
        const rel = args.path === "worklet-url" ? `./${workletFile}` : `./${wasmFile}`;
        return {
          contents: `export default new URL(${JSON.stringify(rel)}, import.meta.url).href;`,
          loader: "js",
        };
      });
    },
  };
}

async function buildHostedEngine(): Promise<void> {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const wasmBytes = await readFile(WASM_SRC);
  const wasmFile = `dsp_kernel.${shortHash(wasmBytes)}.wasm`;
  await writeFile(`${OUT_DIR}/${wasmFile}`, wasmBytes);

  const workletResult = await build({
    entryPoints: ["src/audio/processor.ts"],
    bundle: true,
    minify: true,
    write: false,
    format: "esm",
    target: "es2022",
    platform: "browser",
    plugins: [workletWasmStubPlugin()],
  });
  const workletBytes = workletResult.outputFiles[0].contents;
  const workletFile = `voltaflora-worklet.${shortHash(workletBytes)}.js`;
  await writeFile(`${OUT_DIR}/${workletFile}`, workletBytes);

  await build({
    entryPoints: ["src/engine/synth.ts"],
    outfile: `${OUT_DIR}/engine.js`,
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    banner: {
      js: 'const __VF_ENGINE_BASE__ = new URL("../../", import.meta.url).href;',
    },
    define: {
      "import.meta.env.BASE_URL": "__VF_ENGINE_BASE__",
    },
    plugins: [engineAssetUrlsPlugin(workletFile, wasmFile)],
  });

  const typesSource = await readFile(TYPES_SRC, "utf8");
  const dts =
    typesSource.trimEnd() +
    "\n\n/** Headless Voltaflora synth with smooth parameter fades, quantized musical controls, and dip-swaps. */\n" +
    "export declare function createSynth(options: SynthOptions): Synth;\n";
  await writeFile(`${OUT_DIR}/engine.d.ts`, dts);
}

await buildHostedEngine();
