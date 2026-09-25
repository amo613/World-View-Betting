import path from "node:path";
import { config } from "dotenv";

// The monorepo keeps one .env.local at the repo root; load it here so Next (running
// in apps/web) sees NEXT_PUBLIC_PRIVY_APP_ID for the client bundle and the server
// vars (SOLANA_*, TESTUSDC_MINT, HELIUS_*, DATABASE_URL, PRIVY_*) for the API routes.
config({ path: path.join(import.meta.dirname, "../../.env.local") });

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // A production build can go to its own folder (NEXT_DIST_DIR=.next-prod) so it
  // never disturbs a running dev server that owns .next; `next start` reads the
  // same variable. Used by scripts/verify-reads.ts for the p95 measurement.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Transpile the workspace packages (TS source, not prebuilt), plus maplibre-gl
  // (ESM-only; transpiling smooths its interop). MapLibre's tile-parser worker is
  // served from a self-hosted static file (public/vendor/maplibre/<version>/) via
  // setWorkerUrl in MapShell — see the headers() rule below — so Next never has to
  // emit the worker chunk (which it served as a 404 HTML page → blank map).
  transpilePackages: ["@gev/domain", "@gev/db", "maplibre-gl"],
  // @anchor-lang/core has no `exports` map: bundled, webpack would take the ESM
  // build (no default export). Loading it natively on the server gives the same
  // CJS build tsx and Vitest see (TikTok Battle Bet / Solana-Stock-Comparison gotcha),
  // and keeps its module tree out of every API route's compile.
  serverExternalPackages: ["@anchor-lang/core"],
  // The monorepo root (a stray lockfile in $HOME otherwise confuses Next).
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  // Linting runs via the root flat config (`npm run lint`) plus the pre-commit
  // hook, so Next's build-time lint pass is redundant.
  eslint: { ignoreDuringBuilds: true },
  // Serve the self-hosted MapLibre worker/shared modules with the right caching and
  // no MIME sniffing (they are real .mjs served from /public), the osiris recipe.
  async headers() {
    return [
      {
        source: "/vendor/maplibre/:version/:file*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
