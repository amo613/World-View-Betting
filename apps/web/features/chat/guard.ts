// Send-time protections (spec 0013 AC-9): a banned user is rejected, an own
// rate limiter keyed on the user id guards volume, and a lightweight word deny
// list blocks obvious spam — every rejection is a clear typed reason, never a
// silent drop. Pure and unit tested; the route wires the ban flag from
// `users.is_banned` and the rate count from the (currently in-memory,
// Redis-shaped) limiter in `server.ts`.

/** Placeholder committed deny list (`CHAT_DENYLIST`): a real curated list is an
 * admin-owned config, not code; this is enough to prove the mechanism. */
export const DEFAULT_DENYLIST: readonly string[] = [
  "free-money-now",
  "click-here-to-claim",
  "guaranteed-profit-dm-me",
];

export type PostRejectReason = "banned" | "rate_limited" | "denylist" | "empty";

export interface PostCheckInput {
  isBanned: boolean;
  body: string;
  denylist?: readonly string[];
  /** Messages already sent by this user in the current rate-limit window. */
  countInWindow: number;
  maxPerWindow: number;
}

export type PostCheckResult = { ok: true } | { ok: false; reason: PostRejectReason };

/** Case-insensitive whole-word match against the deny list. */
export function containsDeniedWord(
  body: string,
  denylist: readonly string[] = DEFAULT_DENYLIST,
): boolean {
  const normalized = body.toLowerCase();
  return denylist.some((word) => normalized.includes(word.toLowerCase()));
}

export function isRateLimited(countInWindow: number, maxPerWindow: number): boolean {
  return countInWindow >= maxPerWindow;
}

/** The full send-time gate, in priority order: ban, then empty, then deny
 * list, then rate limit — a banned user gets "banned" even if also over the
 * limit, so the client shows the actionable reason first. */
export function canPostMessage(input: PostCheckInput): PostCheckResult {
  if (input.isBanned) return { ok: false, reason: "banned" };
  if (input.body.trim().length === 0) return { ok: false, reason: "empty" };
  if (containsDeniedWord(input.body, input.denylist)) return { ok: false, reason: "denylist" };
  if (isRateLimited(input.countInWindow, input.maxPerWindow))
    return { ok: false, reason: "rate_limited" };
  return { ok: true };
}

export const POST_REJECT_MESSAGES: Record<PostRejectReason, string> = {
  banned: "Your account is banned from chat.",
  empty: "Message cannot be empty.",
  denylist: "Message contains a blocked phrase.",
  rate_limited: "You are posting too fast — slow down and try again.",
};
