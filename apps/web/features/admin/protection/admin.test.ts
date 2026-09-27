// The Protection tab's server side (spec 0020 AC-10, AC-12): input checks, the Redis
// writes of a manual ban, unban, allowlist and mode switch, and the admin gate.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = [string, ...unknown[]];
const state = vi.hoisted(() => ({
  calls: [] as Call[],
  redis: true,
  gate: { ok: false, status: 401 } as
    { ok: true; user: { id: string } } | { ok: false; status: 401 | 403 },
}));

function fakeRedis() {
  const rec =
    (name: string) =>
    (...args: unknown[]) => {
      state.calls.push([name, ...args]);
      return chain;
    };
  const chain: Record<string, unknown> = {};
  for (const n of ["hset", "expireat", "zadd", "incr", "expire", "del", "zrem"]) chain[n] = rec(n);
  chain.exec = async () => [];
  return {
    multi: () => chain,
    hset: async (...a: unknown[]) => void state.calls.push(["hset", ...a]),
    sadd: async (...a: unknown[]) => void state.calls.push(["sadd", ...a]),
    srem: async (...a: unknown[]) => void state.calls.push(["srem", ...a]),
    xadd: async (...a: unknown[]) => void state.calls.push(["xadd", ...a]),
  };
}

vi.mock("@/lib/redis", () => ({ readyRedis: async () => (state.redis ? fakeRedis() : null) }));
vi.mock("@/lib/db", () => ({ getDb: () => ({}) }));
vi.mock("@/features/admin/auth", () => ({ requireAdmin: async () => state.gate }));

const { adminIpKey, ban, unban, setAllowed, setMode, ProtectionAdminError } =
  await import("./admin");
const { asAdmin } = await import("./gate");

const NOW = 1_790_000_000_000;

beforeEach(() => {
  state.calls = [];
  state.redis = true;
  state.gate = { ok: false, status: 401 };
});

describe("adminIpKey", () => {
  it("keeps IPv4, cuts IPv6 to its /64, accepts a typed /64", () => {
    expect(adminIpKey(" 203.0.113.9 ")).toBe("203.0.113.9");
    expect(adminIpKey("2001:db8:1:2:3:4:5:6")).toBe(adminIpKey("2001:db8:1:2::/64"));
  });
  it("refuses private and junk addresses", () => {
    expect(adminIpKey("10.0.0.1")).toBeNull();
    expect(adminIpKey("127.0.0.1")).toBeNull();
    expect(adminIpKey("fd00::1")).toBeNull();
    expect(adminIpKey("not an ip")).toBeNull();
  });
});

describe("manual ban", () => {
  it("writes the ban hash, its expiry, the index and the offense count, then an event", async () => {
    const out = await ban("203.0.113.9", 2, "scraping", "did:privy:admin", NOW);
    const start = NOW / 1000;
    expect(out).toEqual({ ip: "203.0.113.9", end: start + 7200 });
    expect(state.calls[0]).toEqual([
      "hset",
      "ban:ip:203.0.113.9",
      {
        reason: "scraping",
        level: 2,
        source: "admin",
        start,
        end: start + 7200,
        by: "did:privy:admin",
      },
    ]);
    expect(state.calls).toContainEqual(["expireat", "ban:ip:203.0.113.9", start + 7200]);
    expect(state.calls).toContainEqual(["zadd", "bans", start + 7200, "203.0.113.9"]);
    expect(state.calls).toContainEqual(["incr", "offenses:203.0.113.9"]);
    const ev = state.calls.find((c) => c[0] === "xadd")!;
    expect(ev.slice(1, 5)).toEqual(["sec:events", "MAXLEN", "~", "10000"]);
    expect(ev).toContain("ban");
    expect(ev).toContain("banned");
  });

  it("refuses private addresses and hours outside 1 to 720 before touching Redis", async () => {
    await expect(ban("192.168.1.1", 1, "", "a", NOW)).rejects.toBeInstanceOf(ProtectionAdminError);
    await expect(ban("203.0.113.9", 0, "", "a", NOW)).rejects.toThrow("hours");
    await expect(ban("203.0.113.9", 721, "", "a", NOW)).rejects.toThrow("hours");
    await expect(ban("203.0.113.9", 1.5, "", "a", NOW)).rejects.toThrow("hours");
    expect(state.calls).toEqual([]);
  });

  it("fails loudly without Redis", async () => {
    state.redis = false;
    await expect(ban("203.0.113.9", 1, "", "a", NOW)).rejects.toThrow("Redis");
  });
});

describe("unban, allowlist and modes", () => {
  it("unban removes the hash and the index entry", async () => {
    await unban("203.0.113.9", "a", NOW);
    expect(state.calls).toContainEqual(["del", "ban:ip:203.0.113.9"]);
    expect(state.calls).toContainEqual(["zrem", "bans", "203.0.113.9"]);
  });

  it("allowlist adds and removes the key", async () => {
    await setAllowed("203.0.113.9", true, "a", NOW);
    await setAllowed("203.0.113.9", false, "a", NOW);
    expect(state.calls).toContainEqual(["sadd", "protection:allow", "203.0.113.9"]);
    expect(state.calls).toContainEqual(["srem", "protection:allow", "203.0.113.9"]);
  });

  it("a mode switch writes protection:mode and records an admin event", async () => {
    await setMode("web_limits", "enforce", "did:privy:admin", NOW);
    expect(state.calls[0]).toEqual(["hset", "protection:mode", "web_limits", "enforce"]);
    expect(state.calls[1]).toContain("admin");
    expect(state.calls[1]).toContain("mode:web_limits");
  });
});

describe("asAdmin", () => {
  const req = () => new NextRequest("http://localhost/api/admin/protection");

  it("answers 401 signed out and 403 for a non admin, without running", async () => {
    const run = vi.fn();
    expect((await asAdmin(req(), run)).status).toBe(401);
    state.gate = { ok: false, status: 403 };
    expect((await asAdmin(req(), run)).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs for the admin and maps input errors to 400 and Redis to 503", async () => {
    state.gate = { ok: true, user: { id: "did:privy:admin" } };
    const ok = await asAdmin(req(), async (by) => ({ by }));
    expect(await ok.json()).toEqual({ by: "did:privy:admin" });
    const bad = await asAdmin(req(), async () => {
      throw new ProtectionAdminError("not a public IP address");
    });
    expect(bad.status).toBe(400);
    const down = await asAdmin(req(), async () => {
      throw new ProtectionAdminError("Redis is unavailable");
    });
    expect(down.status).toBe(503);
  });
});
