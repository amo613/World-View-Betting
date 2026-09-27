// The shared rate limiter on the web (spec 0020 AC-13, AC-16): the sliding window
// script in Redis, or the same math in memory when Redis is unusable.
import { createHash } from "node:crypto";
import {
  MemoryWindows,
  SLIDING_WINDOW_LUA,
  WINDOW_SECS,
  type Decision,
} from "@gev/domain/protection";
import { withBudget } from "./store";

const SHA = createHash("sha1").update(SLIDING_WINDOW_LUA).digest("hex");
const memory = new MemoryWindows();

/** One hit against `prefix` (e.g. `rl:public_read:ip:1.2.3.4`) with `limit` per window. */
export async function hit(prefix: string, limit: number, nowMs = Date.now()): Promise<Decision> {
  const args = [prefix, String(limit), String(WINDOW_SECS), ""];
  const reply = await withBudget(async (r) => {
    try {
      return (await r.evalsha(SHA, 1, ...args)) as [number, number, number];
    } catch (e) {
      if (e instanceof Error && e.message.includes("NOSCRIPT"))
        return (await r.eval(SLIDING_WINDOW_LUA, 1, ...args)) as [number, number, number];
      throw e;
    }
  });
  if (reply) return { allowed: reply[0] === 1, remaining: reply[1], retryAfter: reply[2] };
  return memory.hit(prefix, limit, WINDOW_SECS, nowMs);
}
