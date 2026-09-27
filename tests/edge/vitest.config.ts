import { defineConfig } from "vitest/config";

// The edge integration suite (spec 0020 AC-26): runs against the Compose stack in
// infra/edge, started by `npm run test:edge` (infra/edge/test.sh).
export default defineConfig({
  test: {
    include: ["tests/edge/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
