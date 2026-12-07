import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      SCREENSHOT_MCP_LOG_LEVEL: "silent",
      SCREENSHOT_MCP_STATE_DIR: ".tmp-test-state",
      SCREENSHOT_MCP_OUTPUT_DIR: ".tmp-test-output",
    },
    pool: "forks",
    fileParallelism: false,
  },
});
