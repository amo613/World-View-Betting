import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

// Program tests (LiteSVM) run apart from the workspace run: `npm run test:program`.
// They need target/deploy/market.so from `npm run program:build`. They live OUTSIDE
// programs/ on purpose: Anchor treats every directory there as a program. The edge
// suite under edge/ needs its Compose stack and runs through `npm run test:edge`.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  cacheDir: fileURLToPath(new URL("../node_modules/.vite/tests", import.meta.url)),
  test: {
    include: ["**/*.test.ts"],
    exclude: [...configDefaults.exclude, "edge/**"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
