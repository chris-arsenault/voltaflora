import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/browser/**/*.test.ts"],
    env: { VF_STAGE: "release" },
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 90000,
  },
});
