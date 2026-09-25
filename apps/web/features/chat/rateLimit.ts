// In-memory placeholder for the spec 0013 AC-9 send-time rate limiter (keyed on
// the authenticated user id, never per IP, since chat requires a login). This
// is the same shape as a Redis `INCR` + TTL counter and swaps to one at deploy
// (spec 0012 Redis is not wired into apps/web yet); a process-local map is
// fine for a single dev instance and keeps the pure `isRateLimited` check
// (guard.ts) exercised against a real counter rather than a stub.
export interface RateLimitConfig {
  windowMs: number;
  maxPerWindow: number;
}

/** `CHAT_MAX_MSGS_PER_WINDOW` default: 10 messages per 60s. */
export const CHAT_RATE_LIMIT: RateLimitConfig = { windowMs: 60_000, maxPerWindow: 10 };

const windows = new Map<string, { count: number; windowStart: number }>();

/** The count already recorded in the current window, before this message. */
export function currentCount(
  userId: string,
  config: RateLimitConfig = CHAT_RATE_LIMIT,
  now = Date.now(),
): number {
  const entry = windows.get(userId);
  if (!entry || now - entry.windowStart >= config.windowMs) return 0;
  return entry.count;
}

/** Records one more message for this user in the current window. Call only
 * after `canPostMessage` accepted the message, so a rejected send is free. */
export function recordPost(
  userId: string,
  config: RateLimitConfig = CHAT_RATE_LIMIT,
  now = Date.now(),
): void {
  const entry = windows.get(userId);
  if (!entry || now - entry.windowStart >= config.windowMs) {
    windows.set(userId, { count: 1, windowStart: now });
  } else {
    entry.count += 1;
  }
}
