import tseslint from "typescript-eslint";
import nextPlugin from "@next/eslint-plugin-next";

export default tseslint.config(
  {
    ignores: [
      "**/.next/**",
      "**/dist/**",
      "**/node_modules/**",
      "**/target/**",
      "**/.turbo/**",
      "**/next-env.d.ts",
      "**/public/vendor/**",
      "**/.next-prod/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ["apps/web/**/*.{ts,tsx,js,jsx}"],
    plugins: { "@next/next": nextPlugin },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
      "@next/next/no-html-link-for-pages": "off",
    },
  },
  // Spec 0016 AC-1 (DB first): a web read route never touches the chain or an
  // upstream feed. Chain and feed imports, and bare fetch(), are forbidden in
  // the API routes and lib except on the allow list below (the spec's Exceptions:
  // the transaction path, the faucet, the cached balance read, the geocoder
  // proxy and the radio proxy), plus the money state reads the engineer moved to
  // the chain for TikTok Battle Bet parity (session PDA and fee rates:
  // lib/chain-reads.ts, the session route) and the admin's reserve view (spec 0018
  // AC-3: lib/reserve.ts, the treasury route), and the admin write link to the
  // engine that signs admin chain actions (spec 0017 AC-17: lib/engine-admin.ts),
  // and the browser's read only RPC for Privy's wallet screens (app/api/rpc), and
  // the engine's own live viewer counts over the private network (spec 0019 AC-1).
  // This is the only gate.
  {
    files: ["apps/web/app/api/**/*.ts", "apps/web/lib/**/*.ts"],
    ignores: [
      "apps/web/app/api/tx/build/route.ts",
      "apps/web/app/api/tx/execute/route.ts",
      "apps/web/app/api/faucet/route.ts",
      "apps/web/app/api/account/route.ts",
      "apps/web/app/api/session/route.ts",
      "apps/web/app/api/geocode/route.ts",
      "apps/web/app/api/radio/**",
      "apps/web/app/api/rpc/route.ts",
      "apps/web/app/api/markets/viewers/route.ts",
      "apps/web/app/api/markets/[[]id]/readout/route.ts",
      "apps/web/lib/tx.ts",
      "apps/web/lib/execute.ts",
      "apps/web/lib/chain-ingest.ts",
      "apps/web/lib/chain-reads.ts",
      "apps/web/lib/market-sync.ts",
      "apps/web/lib/reserve.ts",
      "apps/web/lib/engine-admin.ts",
      "apps/web/app/api/admin/treasury/route.ts",
      "apps/web/lib/solana.ts",
      "apps/web/lib/server-keys.ts",
      "apps/web/lib/account.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@gev/domain",
              message:
                "The @gev/domain barrel re-exports the Anchor client; read routes import @gev/domain/program, /pool or /portfolio instead (spec 0016 AC-1).",
            },
            {
              name: "@gev/domain/client",
              message: "No chain client in a read route (spec 0016 AC-1).",
            },
            {
              name: "@solana/web3.js",
              message: "No chain reads in a read route (spec 0016 AC-1).",
            },
            { name: "@anchor-lang/core", message: "No Anchor in a read route (spec 0016 AC-1)." },
            {
              name: "@solana/spl-token",
              message: "No token reads in a read route (spec 0016 AC-1).",
            },
          ],
          patterns: [
            {
              group: ["@/features/map/feeds/*", "**/features/map/feeds/*"],
              message:
                "Upstream feeds are ingested by the engine; read the mirror rows (spec 0016 AC-1).",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='fetch']",
          message:
            "No upstream fetch in a read route; the engine ingests, the route reads rows (spec 0016 AC-1).",
        },
      ],
    },
  },
);
