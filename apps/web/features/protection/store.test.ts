// Redis failure handling (spec 0020 AC-16): an error or a slow answer opens the
// breaker, the limiter falls back to memory for every class, Redis is skipped for
// 5 s, and the warning appears once a minute, not per request.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  status: "ready",
  calls: 0,
  behavior: "error" as "error" | "slow" | "ok",
}));

vi.mock("@/lib/redis", () => ({
  getRedis: () => ({
    status: redis.status,
    evalsha: () => {
      redis.calls++;
      if (redis.behavior === "error") return Promise.reject(new Error("ECONNRESET"));
      if (redis.behavior === "slow") return new Promise(() => {});
      return Promise.resolve([1, 9, 0]);
    },
  }),
}));

const { BREAKER_MS, REDIS_BUDGET_MS, redisFailed, resetBreaker, protectionRedis } =
  await import("./store");
const { hit } = await import("./limiter");

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetBreaker();
  redis.calls = 0;
  redis.behavior = "error";
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.useRealTimers();
});

describe("Redis fallback", () => {
  it("an error falls back to memory with the same limit", async () => {
    const d1 = await hit("rl:money:ip:198.51.100.1", 2);
    const d2 = await hit("rl:money:ip:198.51.100.1", 2);
    const d3 = await hit("rl:money:ip:198.51.100.1", 2);
    expect([d1.allowed, d2.allowed, d3.allowed]).toEqual([true, true, false]);
    expect(redis.calls).toBe(1); // the breaker kept the next two away from Redis
  });

  it("a slow answer counts as a failure after the 100 ms budget", async () => {
    vi.useFakeTimers();
    redis.behavior = "slow";
    const p = hit("rl:map:ip:198.51.100.2", 5);
    await vi.advanceTimersByTimeAsync(REDIS_BUDGET_MS);
    expect((await p).allowed).toBe(true);
    expect(protectionRedis()).toBeNull();
  });

  it("the breaker skips Redis for 5 s, then tries again", () => {
    const t0 = 1_000_000;
    redisFailed(t0);
    expect(protectionRedis(t0 + BREAKER_MS - 1)).toBeNull();
    expect(protectionRedis(t0 + BREAKER_MS)).not.toBeNull();
  });

  it("warns once a minute, not per failure", () => {
    const t0 = Date.now() + 3_600_000; // after every warning the other tests caused
    redisFailed(t0);
    redisFailed(t0 + 1_000);
    redisFailed(t0 + 59_999);
    expect(warn).toHaveBeenCalledTimes(1);
    redisFailed(t0 + 60_000);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("a healthy Redis answers from the script", async () => {
    redis.behavior = "ok";
    expect(await hit("rl:social:ip:198.51.100.3", 30)).toEqual({
      allowed: true,
      remaining: 9,
      retryAfter: 0,
    });
    expect(redis.calls).toBe(1);
  });
});
