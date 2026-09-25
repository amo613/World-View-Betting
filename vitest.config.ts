import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Co-located unit tests across the workspace (pure logic: domain, map registry,
// engine-adjacent TS). The LiteSVM program tests run separately with their own
// config (`npm run test:program`, tests/vitest.config.ts) because they load the
// built market.so.
export default defineConfig({
  // The web app's own path alias (apps/web/tsconfig.json), so its modules load in tests as they build.
  resolve: { alias: { "@": fileURLToPath(new URL("./apps/web", import.meta.url)) } },
  test: {
    include: ["apps/**/*.test.ts", "packages/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.next/**", "tests/**"],
  },
});
