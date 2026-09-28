// The Railway project in code (Infrastructure as Code; `railway.json` is deprecated
// and new services cannot read it). Preview with `railway config plan`, apply with
// `railway config apply`. Omitting a resource here deletes it on apply.
// Secrets are `preserve()`: their values live only on Railway, never in this file.
// Region: everything next to Postgres in Amsterdam (europe-west4); replicas, limits
// and the like are set in the dashboard. Restart policy: Railway's default, ON_FAILURE
// with 10 retries, on every service (spec 0020 AC-22); declaring the default here only
// leaves a permanent plan difference, since Railway reports it as unset.
import {
  defineRailway,
  github,
  image,
  postgres,
  preserve,
  project,
  redis,
  service,
  volume,
} from "railway/iac";

const REPO = "amo613/World-View-Betting";
const REGION = "europe-west4-drams3a";

export default defineRailway(() => {
  const Postgres = postgres("Postgres", { region: REGION });
  const Redis = redis("Redis", { region: REGION });
  // A memory cap that evicts keys with an expiry (counters, events, caches) instead of
  // refusing writes under a flood (spec 0020 AC-16).
  Redis.deploy = {
    startCommand:
      '/bin/sh -c "rm -rf $RAILWAY_VOLUME_MOUNT_PATH/lost+found/ && exec docker-entrypoint.sh redis-server --requirepass $REDIS_PASSWORD --save 60 1 --dir $RAILWAY_VOLUME_MOUNT_PATH --maxmemory 768mb --maxmemory-policy volatile-lru"',
  };
  const alerts = { usage: { "100": {}, "80": {}, "95": {} } };
  const postgresVolume = volume("postgres-volume", {
    alerts,
    allowOnlineResize: true,
    region: REGION,
    sizeMB: 5000,
  });
  // The live Redis volume (spec 0020): Railway named it at creation.
  const redisVolume = volume("redis-volume-at1m", {
    alerts,
    allowOnlineResize: true,
    region: REGION,
    sizeMB: 5000,
  });
  const PgBouncer = service("PgBouncer", {
    source: image("ghcr.io/railwayapp-templates/pgbouncer:1", {
      autoUpdates: {
        schedule: [{ day: 6, endHour: 6, startHour: 0 }],
        tagMode: "sha",
        type: "minor",
      },
    }),
    replicas: { "us-west2": 3 },
    deploy: { numReplicas: 3, restartPolicyType: "ALWAYS" },
    networking: { privateNetworkEndpoint: "pgbouncer" },
    tcpProxies: ["5432"],
    env: {
      ADMIN_USERS: preserve(),
      AUTH_QUERY: preserve(),
      AUTH_USER: preserve(),
      DATABASE_PUBLIC_UNPOOLED_URL: preserve(),
      DATABASE_PUBLIC_URL: preserve(),
      DATABASE_UNPOOLED_URL: preserve(),
      DATABASE_URL: preserve(),
      DEFAULT_POOL_SIZE: preserve(),
      MAX_CLIENT_CONN: preserve(),
      MAX_PREPARED_STATEMENTS: preserve(),
      PGHOST: preserve(),
      PGPASSWORD: preserve(),
      PGPORT: preserve(),
      PGUSER: preserve(),
      POOL_MODE: preserve(),
      POSTGRES_DB: preserve(),
      POSTGRES_PASSWORD: preserve(),
      POSTGRES_USER: preserve(),
      SERVER_RESET_QUERY: preserve(),
      UPSTREAM_POSTGRESQL_HOST: preserve(),
    },
  });

  // The evidence search (spec 0017): private only, the engine reaches it at
  // http://searxng.railway.internal:8080.
  const searxng = service("searxng", {
    replicas: { [REGION]: 1 },
    healthcheck: "/healthz",
    healthcheckTimeout: 120,
    env: { SEARXNG_SECRET: preserve(), PORT: "8080" },
  });

  // The engine: oracle, keeper, agent, factories, map ingest, WebSocket fan out.
  const engine = service("engine", {
    source: github(REPO, { branch: "main" }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "apps/engine/Dockerfile",
      watchPatterns: [
        "apps/engine/**",
        "crates/**",
        "programs/**",
        "Cargo.toml",
        "Cargo.lock",
        "apps/web/public/map/**",
        "apps/web/features/map/cameras.data.json",
        ".dockerignore",
        "packages/domain/src/protection/sliding-window.lua",
      ],
    },
    startCommand: "engine",
    healthcheck: "/health",
    // The engine binds its port after reading the program Config and connecting to Postgres.
    healthcheckTimeout: 300,
    replicas: { [REGION]: 1 },
    env: {
      PORT: "8080",
      ENGINE_HTTP_ADDR: "[::]:8080",
      RAILWAY_DATABASE_URL: Postgres.env.DATABASE_URL,
      REDIS_URL: Redis.env.REDIS_URL,
      SEARXNG_URL: "http://searxng.railway.internal:8080",
      MARKET_PROGRAM_ID: "2ZEq8L6JRFbgKbiLHM9cBPPjCuBEC5yBbeTt1F4ti8t9",
      AGENT_MODEL: "anthropic/claude-sonnet-5",
      AGENT_COST_BUDGET_DAILY: "5",
      // Spec 0021: the OSINT analyst and its own daily cap in USD.
      OSINT_MODEL: "openai/gpt-6-luna",
      OSINT_BUDGET_DAILY_USD: "2",
      FACTORY_AI_MAX_PER_DAY: "10",
      RUST_LOG: "info",
      HELIUS_KEEPER_WRITE_RPC_URL: preserve(),
      HELIUS_KEEPER_READ_RPC_URL: preserve(),
      KEEPER_SECRET_KEY: preserve(),
      SOLANA_ADMIN_SECRET_KEY: preserve(),
      ORACLE_SIGNING_KEY: preserve(),
      OPENROUTER_API_KEY: preserve(),
      CONGRESS_GOV_API_KEY: preserve(),
      ADMIN_ENGINE_SECRET: preserve(),
      PARALLEL_API_KEY: preserve(),
      UCDP_API_KEY: preserve(),
      FRED_API_KEY: preserve(),
      NASA_FIRMS_API_KEY: preserve(),
      AISSTREAM_API_KEY: preserve(),
      NEWS_LITE_API_KEY: preserve(),
      FINNHUB_API_KEY: preserve(),
      EIA_API_KEY: preserve(),
      ENTSOE_API_KEY: preserve(),
      // Web push (spec 0019 AC-23).
      VAPID_PUBLIC_KEY: preserve(),
      VAPID_PRIVATE_KEY: preserve(),
      // The two more judges of a free form result (spec 0019 AC-29).
      AGENT_JUDGE_MODELS: "openai/gpt-5-mini,google/gemini-2.5-flash",
      // Telegram alerts (spec 0019 AC-23): the bot token lives here, its name on the web.
      TELEGRAM_BOT_TOKEN: preserve(),
      // The edge secret (spec 0020): the gate and /internal/* accept only the edge.
      EDGE_SECRET: preserve(),
      // Verifies socket tickets (spec 0020 AC-21), the same value as on the web.
      SOCKET_TICKET_SECRET: preserve(),
      // Only the edge may open sockets; without EDGE_SECRET the engine does not start
      // (spec 0020 AC-2). The engine has no public domain.
      REQUIRE_EDGE: "1",
    },
  });

  // The web: Next.js, the map and the market UI.
  const web = service("web", {
    source: github(REPO, { branch: "main" }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "apps/web/Dockerfile",
      watchPatterns: [
        "apps/web/**",
        "packages/**",
        "package.json",
        "package-lock.json",
        "tsconfig.base.json",
        ".dockerignore",
      ],
    },
    startCommand: "/app/node_modules/.bin/next start -H ::",
    healthcheck: "/api/health",
    healthcheckTimeout: 300,
    replicas: { [REGION]: 1 },
    env: {
      RAILWAY_DATABASE_URL: Postgres.env.DATABASE_URL,
      // ioredis resolves the private host over IPv4 and IPv6 with family=0.
      REDIS_URL: "${{Redis.REDIS_URL}}?family=0",
      ENGINE_HTTP_URL: "http://engine.railway.internal:8080",
      TESTUSDC_MINT: "7tdUsgvFhytSueCHhWtxUiZjbZhT5YyQaDVezECNVuPb",
      SOLANA_ADMIN_PUBKEY: "A5u8zXokDHLiV7DxEhZAXZJUPzKpZNFi3Uw2kFKXG3BZ",
      // Build time (inlined into the bundle): the public Privy ids. The socket is the
      // page's own host, wss://<edge>/ws (spec 0020 AC-23).
      NEXT_PUBLIC_PRIVY_APP_ID: "cmu8d132500u10cl0n7lmqye1",
      NEXT_PUBLIC_PRIVY_CLIENT_ID: "client-WY6doUfHxhGVvuUM3YWxxg48ziCe5MpkEhrWBbBLtJ2YA",
      HELIUS_KEEPER_WRITE_RPC_URL: preserve(),
      HELIUS_KEEPER_READ_RPC_URL: preserve(),
      SOLANA_RPC_URL: preserve(),
      SOLANA_ADMIN_SECRET_KEY: preserve(),
      ADMIN_ENGINE_SECRET: preserve(),
      // Web push (spec 0019 AC-23): the browser subscribes with this key.
      VAPID_PUBLIC_KEY: preserve(),
      // Telegram alerts (spec 0019 AC-23): the bot's name for the link.
      TELEGRAM_BOT_USERNAME: preserve(),
      // The NGINX edge (spec 0020): the fixed private port it proxies to, the secret
      // it proves itself with, its private URL, and its public URL for the redirect.
      PORT: "3000",
      EDGE_SECRET: preserve(),
      EDGE_INTERNAL_URL: "http://edge.railway.internal:8080",
      EDGE_PUBLIC_URL: preserve(),
      // Only traffic through the edge is served; the old domain redirects pages there
      // and refuses its API (spec 0020 AC-2, AC-24).
      REQUIRE_EDGE: "1",
      // Signs socket tickets (spec 0020 AC-21), the same value as on the engine.
      SOCKET_TICKET_SECRET: preserve(),
    },
  });

  // The NGINX edge (spec 0020): ModSecurity with the OWASP CRS, the only public entry.
  // `/ws` goes to the engine, everything else to the web, both over the private network.
  // Stateless: scaling out is raising `replicas`.
  const edge = service("edge", {
    source: github(REPO, { branch: "main" }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "infra/edge/Dockerfile",
      watchPatterns: ["infra/edge/**"],
    },
    healthcheck: "/healthz",
    healthcheckTimeout: 120,
    replicas: { [REGION]: 1 },
    env: {
      PORT: "8080",
      EDGE_SECRET: preserve(),
      // Spec 0020 task 24: both enforced after the observe window (2026-09-28).
      EDGE_MODE: "enforce",
      MODSEC_RULE_ENGINE: "On",
      WEB_UPSTREAM: "web.railway.internal:3000",
      ENGINE_UPSTREAM: "engine.railway.internal:8080",
    },
  });

  return project("gods-eye-view", {
    resources: [
      PgBouncer,
      Postgres,
      searxng,
      Redis,
      engine,
      web,
      edge,
      postgresVolume,
      redisVolume,
    ],
  });
});
