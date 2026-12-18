import { olos } from "olos/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [olos(), react()],
  server: { port: 8000, strictPort: true, watch: { ignored: ["**/coverage/**"] } },
  worker: { format: "es" },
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
