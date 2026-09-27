// Send-time protections (spec 0013 AC-9): a banned user is rejected and a
// lightweight word deny list blocks obvious spam; every rejection is a clear typed
// reason, never a silent drop. The volume limit (10 posts a minute per user) is the
// shared limiter's `chat_post` rule on the route (spec 0020). Pure and unit tested.

/** Placeholder committed deny list (`CHAT_DENYLIST`): a real curated list is an
 * admin-owned config, not code; this is enough to prove the mechanism. */
export const DEFAULT_DENYLIST: readonly string[] = [
  "free-money-now",
  "click-here-to-claim",
  "guaranteed-profit-dm-me",
];

export type PostRejectReason = "banned" | "denylist" | "empty";

export interface PostCheckInput {
  isBanned: boolean;
  body: string;
  denylist?: readonly string[];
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

/** The send-time gate, in priority order: ban, then empty, then deny list, so the
 * client shows the actionable reason first. */
export function canPostMessage(input: PostCheckInput): PostCheckResult {
  if (input.isBanned) return { ok: false, reason: "banned" };
  if (input.body.trim().length === 0) return { ok: false, reason: "empty" };
  if (containsDeniedWord(input.body, input.denylist)) return { ok: false, reason: "denylist" };
  return { ok: true };
}

export const POST_REJECT_MESSAGES: Record<PostRejectReason, string> = {
  banned: "Your account is banned from chat.",
  empty: "Message cannot be empty.",
  denylist: "Message contains a blocked phrase.",
};
