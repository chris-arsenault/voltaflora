import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

function marketplaceHtmlPlugin(): Plugin {
  return {
    name: "voltaflora-market-html",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? "/";
        const pathname = url.split("?")[0];
        const isSpaRoute =
          pathname === "/" || pathname === "/index.html" || pathname.startsWith("/items/");
        if (isSpaRoute) {
          const qs = url.includes("?") ? "?" + url.split("?")[1] : "";
          req.url = "/market.html" + qs;
        }
        next();
      });
    },
    closeBundle() {
      const outDir = path.resolve(__dirname, "dist-market");
      const builtHtml = path.join(outDir, "market.html");
      const indexHtml = path.join(outDir, "index.html");
      if (fs.existsSync(builtHtml)) {
        fs.renameSync(builtHtml, indexHtml);
      }
    },
  };
}

export default defineConfig({
  cacheDir: "node_modules/.vite-market",
  plugins: [react(), marketplaceHtmlPlugin()],
  server: { port: 8001, strictPort: false },
  build: {
    outDir: "dist-market",
    emptyOutDir: true,
    target: "es2022",
    cssCodeSplit: false,
    rollupOptions: {
      input: path.resolve(__dirname, "market.html"),
      output: {
        entryFileNames: "assets/index-[hash].js",
        chunkFileNames: "assets/chunk-[name]-[hash].js",
        assetFileNames(assetInfo) {
          if (assetInfo.names?.some((n) => n.endsWith(".css"))) {
            return "assets/index-[hash][extname]";
          }
          return "assets/[name]-[hash][extname]";
        },
        manualChunks(id) {
          if (id.endsWith("/samples/banks.json")) return "sample-zones";
        },
      },
    },
  },
});
