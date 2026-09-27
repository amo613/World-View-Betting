// The sliding window math of `sliding-window.lua`, pure (spec 0020): the reference
// model the unit tests run with a fixed clock, and the in memory fallback when
// Redis is unreachable. Two fixed windows; the previous one counts in proportion to
// how much of it still overlaps the sliding window.

export interface WindowState {
  /** Count in the current fixed window. */
  cur: number;
  /** Count in the previous fixed window. */
  prev: number;
}

export interface Decision {
  allowed: boolean;
  remaining: number;
  /** Seconds until a request would be allowed again (0 when allowed). */
  retryAfter: number;
}

/** The start (ms) of the fixed window holding `nowMs`. */
export const windowStart = (nowMs: number, windowSecs: number): number =>
  nowMs - (nowMs % (windowSecs * 1000));

/** The decision for one request, exactly as the Lua script computes it. */
export function decide(
  state: WindowState,
  nowMs: number,
  limit: number,
  windowSecs: number,
): Decision {
  const window = windowSecs * 1000;
  const elapsed = nowMs - windowStart(nowMs, windowSecs);
  const count = state.cur + (state.prev * (window - elapsed)) / window;
  if (count + 1 <= limit)
    return { allowed: true, remaining: Math.floor(limit - count - 1), retryAfter: 0 };
  const wait =
    state.cur + 1 > limit || state.prev === 0
      ? window - elapsed
      : window - ((limit - 1 - state.cur) * window) / state.prev - elapsed;
  return { allowed: false, remaining: 0, retryAfter: Math.max(1, Math.ceil(wait / 1000)) };
}

/** An in process limiter over the same math (the Redis fallback, spec 0020 AC-16):
 * one entry per key, at most `maxKeys` (oldest dropped first). */
export class MemoryWindows {
  private readonly counts = new Map<string, { start: number; cur: number; prev: number }>();
  constructor(private readonly maxKeys = 10_000) {}

  hit(key: string, limit: number, windowSecs: number, nowMs: number): Decision {
    const start = windowStart(nowMs, windowSecs);
    const window = windowSecs * 1000;
    const e = this.counts.get(key);
    let state: WindowState;
    if (!e) state = { cur: 0, prev: 0 };
    else if (e.start === start) state = { cur: e.cur, prev: e.prev };
    else if (e.start === start - window) state = { cur: 0, prev: e.cur };
    else state = { cur: 0, prev: 0 };
    const d = decide(state, nowMs, limit, windowSecs);
    if (d.allowed) {
      this.counts.delete(key);
      this.counts.set(key, { start, cur: state.cur + 1, prev: state.prev });
      if (this.counts.size > this.maxKeys) {
        const oldest = this.counts.keys().next().value;
        if (oldest !== undefined) this.counts.delete(oldest);
      }
    }
    return d;
  }
}
