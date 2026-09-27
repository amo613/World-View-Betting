// The NGINX edge in the Compose stack (spec 0020 AC-1, AC-2, AC-4, AC-10, AC-11, AC-26):
// front (Railway stand in) :8088 -> edge -> web stub / engine; Redis on :6390.
import { execFileSync } from "node:child_process";
import Redis from "ioredis";
import { afterAll, describe, expect, it } from "vitest";

const EDGE = "http://127.0.0.1:8088";
const MODE = process.env.EDGE_MODE ?? "observe";
const redis = new Redis("redis://127.0.0.1:6390", { lazyConnect: false, maxRetriesPerRequest: 1 });
afterAll(() => redis.quit());

let n = 0;
/** A fresh public test address per call (never private, so never exempt). */
const client = () => `198.51.100.${(n++ % 250) + 1}`;

interface Echo {
  method: string;
  url: string;
  headers: Record<string, string>;
}

const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${EDGE}${path}`, { headers: { "user-agent": "edge-suite", ...headers } });

const XSS = "/?q=%3Cscript%3Ealert(1)%3C/script%3E";

/** Poll `check` every 500 ms until it holds or `ms` pass. */
async function until(check: () => Promise<boolean>, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** The address's events of `kind` in the stream, newest first, since `sinceMs`
 * (each run of the suite reuses the same test addresses). */
async function eventsOf(ip: string, kind: string, sinceMs = 0): Promise<Record<string, string>[]> {
  const rows = await redis.xrevrange("sec:events", "+", "-", "COUNT", 2000);
  return rows
    .map(([, f]) => Object.fromEntries(f.flatMap((v, i) => (i % 2 ? [] : [[v, f[i + 1]!]]))))
    .filter((e) => e.ip === ip && e.kind === kind && Number(e.ts) >= sinceMs);
}

/** The engine reads `protection:mode` at most every 5 s. */
const modeCache = () => new Promise((r) => setTimeout(r, 5_500));

/** Forget everything the ban tests wrote about an address. */
const forget = (ip: string) =>
  redis.del(`ban:ip:${ip}`, `strikes:${ip}`, `offenses:${ip}`).then(() => redis.zrem("bans", ip));

describe("the edge (spec 0020)", () => {
  it("answers its own health check", async () => {
    const r = await get("/healthz");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("ok");
  });

  it("takes the client from the appended value and replaces the forged headers (AC-2)", async () => {
    const ip = client();
    const r = await get("/", {
      "x-test-client": ip,
      "x-forwarded-for": "203.0.113.9",
      "x-real-ip": "6.6.6.6",
      "x-edge-auth": "forged",
    });
    expect(r.status).toBe(200);
    const echo = (await r.json()) as Echo;
    expect(echo.headers["x-real-ip"]).toBe(ip);
    expect(echo.headers["x-forwarded-for"]).toBe(ip);
    expect(echo.headers["x-edge-auth"]).toBe("test-edge-secret");
    expect(echo.headers["x-forwarded-proto"]).toBe("https");
    expect(echo.headers["x-request-id"]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("sends nothing but /ws to the engine (AC-1)", async () => {
    for (const path of [
      "/internal/gate",
      "/templates/validate",
      "/oracle/readout/1",
      "/viewers",
      "/health",
    ]) {
      const r = await get(path, { "x-test-client": client() });
      const echo = (await r.json()) as Echo;
      expect(echo.url, path).toBe(path); // answered by the web, which has no such route
    }
  });

  it("keeps the deep health check private", async () => {
    const r = await get("/healthz/deep", { "x-test-client": client() });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: "blocked" });
  });

  it("passes the WebSocket upgrade to the engine (AC-4)", async () => {
    const ws = new WebSocket("ws://127.0.0.1:8088/ws");
    const opened = await new Promise<boolean>((resolve) => {
      ws.onopen = () => resolve(true);
      ws.onerror = () => resolve(false);
      setTimeout(() => resolve(false), 10_000);
    });
    expect(opened).toBe(true);
    ws.close();
  });

  it("refuses a banned address through the gate, with the ban's end (AC-11)", async () => {
    const ip = client();
    const until = Math.floor(Date.now() / 1000) + 600;
    await redis.hset(`ban:ip:${ip}`, "end", String(until));
    try {
      const r = await get("/", { "x-test-client": ip });
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: "banned", until });
      // Another address passes.
      expect((await get("/", { "x-test-client": client() })).status).toBe(200);
    } finally {
      await redis.del(`ban:ip:${ip}`);
    }
  });

  it("serves static assets without limits even in a burst", async () => {
    const ip = client();
    const statuses = await Promise.all(
      // 90 at once: far past the page zone's burst of 60, below the connection cap of 100.
      Array.from({ length: 90 }, () =>
        get("/_next/static/chunk.js", { "x-test-client": ip }).then((r) => r.status),
      ),
    );
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it(`reports ${MODE} limits for a page burst, as edge limit events (AC-5)`, async () => {
    const ip = client();
    const since = Date.now();
    // 160 at once: past the page zone's burst of 60 even when two instances share it.
    const statuses = await Promise.all(
      Array.from({ length: 160 }, () => get("/", { "x-test-client": ip }).then((r) => r.status)),
    );
    if (MODE === "observe") expect(statuses.every((s) => s === 200)).toBe(true);
    else {
      expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
      const limited = await get("/", { "x-test-client": ip });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("1");
      expect(await limited.json()).toEqual({ error: "rate_limited", retryAfter: 1 });
    }
    // The forwarder carries the rejected log lines to the engine every second.
    expect(await until(async () => (await eventsOf(ip, "limit", since)).length > 0, 10_000)).toBe(
      true,
    );
    const [event] = await eventsOf(ip, "limit", since);
    expect(event).toMatchObject({
      layer: "edge",
      mode: MODE,
      status: MODE === "observe" ? "would_limit" : "limited",
    });
    expect(["edge_req", "edge_conn"]).toContain(event!.rule);
  });

  it("micro caches the public API and the embed, never with a cookie (AC-6)", async () => {
    for (const base of ["/api/public/v1/markets", "/embed/market/1"]) {
      const path = `${base}?probe=${Date.now()}`;
      const first = await get(path, { "x-test-client": client() });
      expect(first.headers.get("x-cache-status"), path).toBe("MISS");
      // Two edge instances each fill their own cache: within two repeats one is a HIT,
      // carrying a body an earlier MISS fetched.
      const answers = [first];
      for (let i = 0; i < 2; i++) answers.push(await get(path, { "x-test-client": client() }));
      const bodies = await Promise.all(
        answers.map(async (r) => ({
          status: r.headers.get("x-cache-status"),
          limit: r.headers.get("ratelimit-limit"),
          at: ((await r.json()) as { at: number }).at,
        })),
      );
      const hit = bodies.find((b) => b.status === "HIT");
      expect(hit, path).toBeDefined();
      expect(bodies.filter((b) => b.status === "MISS").map((b) => b.at)).toContain(hit!.at);
      expect(hit!.limit).toBeNull();
      const withCookie = await get(path, { "x-test-client": client(), cookie: "privy-token=x" });
      expect(withCookie.headers.get("x-cache-status"), path).toBe("BYPASS");
    }
  });

  it("records strikes and a would_ban while bans are observed (AC-10)", async () => {
    const ip = MODE === "observe" ? "203.0.113.21" : "203.0.113.22";
    await forget(ip);
    for (let i = 0; i < 5; i++) await get(XSS, { "x-test-client": ip });
    // The forwarder posts every second.
    expect(await until(async () => (await eventsOf(ip, "ban")).length > 0, 10_000)).toBe(true);
    const [ban] = await eventsOf(ip, "ban");
    expect(ban).toMatchObject({
      status: "would_ban",
      mode: "observe",
      layer: "edge",
      rule: "shield",
    });
    // The CRS reports its own mode: blocking in the enforce run (MODSEC_RULE_ENGINE=On).
    const crsOn = process.env.MODSEC_RULE_ENGINE === "On";
    const [shield] = await eventsOf(ip, "shield");
    expect(shield).toMatchObject({
      rule: "949110",
      status: crsOn ? "blocked" : "would_block",
      mode: crsOn ? "enforce" : "observe",
    });
    expect(await redis.exists(`ban:ip:${ip}`)).toBe(0);
    await forget(ip);
  });

  if (MODE === "observe") {
    it("bans after five attacks, and the break glass script lifts it (AC-10, AC-11)", async () => {
      const ip = "203.0.113.31";
      await forget(ip);
      await redis.hset("protection:mode", "bans", "enforce");
      await modeCache();
      try {
        for (let i = 0; i < 5; i++) await get(XSS, { "x-test-client": ip });
        expect(await until(async () => (await redis.exists(`ban:ip:${ip}`)) === 1, 10_000)).toBe(
          true,
        );
        const ban = await redis.hgetall(`ban:ip:${ip}`);
        expect(ban).toMatchObject({ level: "1", source: "shield", by: "engine" });
        expect(Number(ban.end) - Number(ban.start)).toBe(3_600);
        expect(Number(await redis.zscore("bans", ip))).toBe(Number(ban.end));
        expect(await redis.get(`offenses:${ip}`)).toBe("1");
        expect((await eventsOf(ip, "ban"))[0]).toMatchObject({ status: "banned", mode: "enforce" });

        // The gate caches its earlier allow for up to 30 s per address.
        let banned: Response | null = null;
        expect(
          await until(async () => {
            banned = await get("/", { "x-test-client": ip });
            return banned.status === 403;
          }, 40_000),
        ).toBe(true);
        expect(await banned!.json()).toEqual({ error: "banned", until: Number(ban.end) });

        execFileSync("npx", ["tsx", "scripts/protection-unban.ts", ip, "--no-wait"], {
          env: { ...process.env, PROTECTION_REDIS_URL: "redis://127.0.0.1:6390" },
          stdio: "pipe",
        });
        expect(await redis.exists(`ban:ip:${ip}`)).toBe(0);
        expect(await redis.zscore("bans", ip)).toBeNull();
        expect((await eventsOf(ip, "unban"))[0]).toMatchObject({ rule: "break_glass" });
        // Within 30 s (the gate cache) the address passes again.
        expect(
          await until(async () => (await get("/", { "x-test-client": ip })).status === 200, 40_000),
        ).toBe(true);
      } finally {
        await redis.hdel("protection:mode", "bans");
        await forget(ip);
      }
    }, 120_000);

    it("a honeypot hit bans at once while bans are enforced (AC-10)", async () => {
      const ip = "203.0.113.41";
      await forget(ip);
      await redis.hset("protection:mode", "bans", "enforce");
      await modeCache();
      try {
        await get("/wp-login.php", { "x-test-client": ip });
        expect(await until(async () => (await redis.exists(`ban:ip:${ip}`)) === 1, 10_000)).toBe(
          true,
        );
        expect(await redis.hget(`ban:ip:${ip}`, "source")).toBe("honeypot");
      } finally {
        await redis.hdel("protection:mode", "bans");
        await forget(ip);
        await modeCache();
      }
    }, 30_000);
  } else {
    it("own rules answer blocked in enforce mode (AC-9, AC-11)", async () => {
      for (const [path, ua] of [
        ["/wp-login.php", "edge-suite"],
        ["/", "sqlmap/1.8"],
      ] as const) {
        const ip = client();
        const r = await fetch(`${EDGE}${path}`, {
          headers: { "user-agent": ua, "x-test-client": ip },
        });
        expect(r.status, path).toBe(403);
        expect(await r.json()).toEqual({ error: "blocked" });
        await forget(ip);
      }
    });
  }
});
