// The route wrapper (spec 0020 AC-13, AC-14, AC-17): Redis is absent here, so the
// limiter runs its in memory fallback (AC-16); modes, bans and the viewer are stubbed.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProtectionMode } from "@gev/domain/protection";

const state = vi.hoisted(() => ({
  webMode: "observe" as ProtectionMode,
  bannedUntil: null as number | null,
  allowlisted: false,
  viewer: null as { userId: string; wallets: { address: string; chainType: string }[] } | null,
}));

vi.mock("./modes", () => ({
  modes: async () => ({ web_limits: state.webMode, ws_limits: "observe", bans: "observe" }),
}));
vi.mock("./bans", () => ({
  standing: async () => ({ bannedUntil: state.bannedUntil, allowlisted: state.allowlisted }),
}));
vi.mock("@/lib/auth", () => ({
  getViewer: async () => state.viewer,
  viewerWallet: (v: { wallets: { address: string }[] }) => v.wallets[0] ?? null,
}));

const { protect, checksFor, rulesFor } = await import("./protect");

let n = 0;
const req = (ua: string | null = "vitest", ip?: string) => {
  const headers: Record<string, string> = {
    "x-forwarded-for": ip ?? `198.51.100.${(n++ % 200) + 1}`,
  };
  if (ua) headers["user-agent"] = ua;
  return new Request("http://localhost/api/markets", { headers });
};
const ok = () => new Response("ok");

beforeEach(() => {
  state.webMode = "observe";
  state.bannedUntil = null;
  state.allowlisted = false;
  state.viewer = null;
});

describe("protect() (spec 0020)", () => {
  it("counts a visitor per IP and a signed in user per user plus the IP backstop", () => {
    const rule = { name: "public_read", perUser: 240, perVisitorIp: 240, backstopIp: 480 };
    expect(checksFor([rule], "1.2.3.4", null)).toEqual([
      { key: "rl:public_read:ip:1.2.3.4", limit: 240, subject: "ip:1.2.3.4", rule },
    ]);
    expect(checksFor([rule], "1.2.3.4", "did:privy:a").map((c) => [c.key, c.limit])).toEqual([
      ["rl:public_read:u:did:privy:a", 240],
      ["rl:public_read:ip:1.2.3.4", 480],
    ]);
  });

  it("observe mode lets the 241st request through; enforce answers the 429 contract", async () => {
    const handler = vi.fn(ok);
    const route = protect("public_read", handler);
    for (let i = 0; i < 241; i++)
      expect((await route(req("vitest", "203.0.113.50"), {})).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(241);

    state.webMode = "enforce";
    const limited = await route(req("vitest", "203.0.113.50"), {});
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(limited.headers.get("RateLimit-Limit")).toBe("240");
    expect(await limited.json()).toEqual({
      error: "rate_limited",
      retryAfter: Number(limited.headers.get("Retry-After")),
    });

    const fresh = await route(req("vitest", "203.0.113.51"), {});
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get("RateLimit-Remaining")).toBe("239");
  });

  it("refuses a banned address and exempts private addresses, the allowlist and the admin", async () => {
    state.webMode = "enforce";
    state.bannedUntil = 1_900_000_000;
    const banned = await protect("public_read", ok)(req(), {});
    expect(banned.status).toBe(403);
    expect(await banned.json()).toEqual({ error: "banned", until: 1_900_000_000 });
    state.bannedUntil = null;

    const money = protect("money", ok);
    for (let i = 0; i < 70; i++)
      expect((await money(req("vitest", "10.0.0.5"), {})).status).toBe(200);
    state.allowlisted = true;
    for (let i = 0; i < 70; i++)
      expect((await money(req("vitest", "203.0.113.60"), {})).status).toBe(200);
    state.allowlisted = false;
    process.env.SOLANA_ADMIN_PUBKEY = "AdminWallet111";
    state.viewer = {
      userId: "did:privy:admin",
      wallets: [{ address: "AdminWallet111", chainType: "solana" }],
    };
    for (let i = 0; i < 70; i++)
      expect((await money(req("vitest", "203.0.113.61"), {})).status).toBe(200);
  });

  it("holds a request without a user agent to the public API numbers", async () => {
    state.webMode = "enforce";
    const map = protect("map", ok);
    for (let i = 0; i < 60; i++)
      expect((await map(req(null, "203.0.113.70"), {})).status).toBe(200);
    expect((await map(req(null, "203.0.113.70"), {})).status).toBe(429);
    // With a user agent the map budget applies.
    for (let i = 0; i < 100; i++)
      expect((await map(req("vitest", "203.0.113.71"), {})).status).toBe(200);
  });

  it("adds the public API numbers to a request without a user agent, never swaps its class", () => {
    const names = (hasAgent: boolean) =>
      rulesFor("social", ["chat_post"], hasAgent).map((r) => r.name);
    expect(names(true)).toEqual(["social", "chat_post"]);
    expect(names(false)).toEqual(["social", "chat_post", "no_agent"]);
  });

  it("keeps the money and chat limits for a signed in user who drops the user agent", async () => {
    state.webMode = "enforce";
    state.viewer = { userId: "did:privy:noagent", wallets: [] };
    const money = protect("money", ok);
    for (let i = 0; i < 20; i++)
      expect((await money(req(null, "203.0.113.72"), {})).status).toBe(200);
    // The 21st: the money class's 20 per user holds; the no agent rule alone allowed 60.
    expect((await money(req(null, "203.0.113.72"), {})).status).toBe(429);

    state.viewer = { userId: "did:privy:noagent-chat", wallets: [] };
    const post = protect("social", ok, { extra: ["chat_post"] });
    for (let i = 0; i < 10; i++)
      expect((await post(req(null, "203.0.113.73"), {})).status).toBe(200);
    expect((await post(req(null, "203.0.113.73"), {})).status).toBe(429);
  });

  it("adds the chat rule on top of the class", async () => {
    state.webMode = "enforce";
    state.viewer = { userId: "did:privy:chatter", wallets: [] };
    const post = protect("social", ok, { extra: ["chat_post"] });
    for (let i = 0; i < 10; i++)
      expect((await post(req("vitest", "203.0.113.80"), {})).status).toBe(200);
    expect((await post(req("vitest", "203.0.113.80"), {})).status).toBe(429);
  });

  it("never limits the health route", async () => {
    state.webMode = "enforce";
    const health = protect("health", ok);
    for (let i = 0; i < 300; i++)
      expect((await health(req(null, "203.0.113.90"), {})).status).toBe(200);
  });
});
