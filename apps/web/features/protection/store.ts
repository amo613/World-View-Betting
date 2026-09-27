// Protection's Redis access (spec 0020): every call has a 100 ms budget, and a
// circuit breaker skips Redis for 5 s after a failure, so an outage never adds
// latency to every request (AC-16). Callers get null when Redis is unusable.
import type Redis from "ioredis";
import { getRedis } from "@/lib/redis";

export const REDIS_BUDGET_MS = 100;
export const BREAKER_MS = 5_000;

let brokenUntil = 0;
let lastWarn = 0;

/** Record a failure: open the breaker and warn at most once a minute. */
export function redisFailed(nowMs = Date.now()): void {
  brokenUntil = nowMs + BREAKER_MS;
  if (nowMs - lastWarn >= 60_000) {
    lastWarn = nowMs;
    console.warn("[protection] Redis unavailable; limiting in memory for now");
  }
}

/** The ready handle, or null while the breaker is open or Redis is not connected. */
export function protectionRedis(nowMs = Date.now()): Redis | null {
  if (nowMs < brokenUntil) return null;
  const r = getRedis();
  if (!r || r.status !== "ready") return null;
  return r;
}

/** Run `op` within the budget; null (and the breaker opens) on error or timeout. */
export async function withBudget<T>(op: (r: Redis) => Promise<T>): Promise<T | null> {
  const r = protectionRedis();
  if (!r) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      op(r),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("redis budget")), REDIS_BUDGET_MS);
      }),
    ]);
  } catch {
    redisFailed();
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** For tests: close the breaker. */
export const resetBreaker = (): void => {
  brokenUntil = 0;
};
