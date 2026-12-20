import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/browser/**/*.test.ts"],
    globalSetup: ["./tests/browser/postgres.ts"],
    env: { VF_STAGE: "release" },
    fileParallelism: true,
    testTimeout: 60000,
    hookTimeout: 90000,
  },
});
