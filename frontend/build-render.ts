import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";

await build({
  entryPoints: ["src/render/cli.ts"],
  outfile: "dist-render/index.mjs",
  platform: "node",
  target: "node24",
  format: "esm",
  bundle: true,
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  define: { "import.meta.env.BASE_URL": '"/"' },
});
await mkdir("dist-render/wasm", { recursive: true });
await cp("src/audio/wasm/dsp_kernel.wasm", "dist-render/wasm/dsp_kernel.wasm");
await cp("public/audio", "dist-render/audio", { recursive: true });
// CI packages the same Node 24 executable used for the build in the API layer.
if (process.platform === "linux" && process.arch === "x64") {
  await cp(process.execPath, "dist-render/node");
}
