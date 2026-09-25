import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";
import { resolveDatabaseUrl } from "./packages/db/src/env";

config({ path: ".env.local" });

// The Railway database only (spec 0016 AC-6): public URL locally, private URL
// deployed; a localhost URL is refused by the resolver.
export default defineConfig({
  schema: "./packages/db/src/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: resolveDatabaseUrl() },
  strict: true,
  verbose: true,
});
