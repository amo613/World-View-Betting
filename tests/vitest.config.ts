import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Program tests (LiteSVM) run apart from the workspace run: `npm run test:program`.
// They need target/deploy/market.so from `anchor build` (DEPLOY.md). They live
// OUTSIDE programs/ on purpose: Anchor treats every directory there as a program.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  cacheDir: fileURLToPath(new URL("../node_modules/.vite/tests", import.meta.url)),
  test: {
    include: ["**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
