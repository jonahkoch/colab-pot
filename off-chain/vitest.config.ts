import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Devnet suites share one faucet and one chain: run test files one at a
    // time so their top-ups and UTxOs don't collide.
    fileParallelism: false,
  },
});
