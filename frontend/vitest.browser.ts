import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/browser/**/*.test.ts"],
    globalSetup: ["./tests/browser/warmupVite.ts", "./tests/browser/postgres.ts"],
    env: { VF_STAGE: "browser" },
    fileParallelism: true,
    testTimeout: 60000,
    hookTimeout: 90000,
    // The default of 1 s is too short for a server round trip on a loaded CI runner.
    expect: { poll: { timeout: 10000 } },
  },
});
