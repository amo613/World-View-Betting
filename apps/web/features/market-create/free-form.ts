// Free form markets (spec 0017 AC-4, AC-6): a signed in user asks a question with an
// end date; the engine's agent writes the rules (draft `rules_ready`), the user
// confirms them, and the AI approval decides (apps/engine/src/agent/drafts.rs).
// Pure, no I/O: the checks the server runs before the draft is written.
import { createHash } from "node:crypto";

/** FREE_FORM_MIN_HORIZON and FREE_FORM_MAX_HORIZON: 1 hour to 60 days ahead. */
export const FREE_FORM_MIN_HORIZON_SECS = 3_600;
export const FREE_FORM_MAX_HORIZON_SECS = 60 * 86_400;
/** At most 5 free form markets per user per day (the spec 0009 limiter). */
export const FREE_FORM_MAX_PER_DAY = 5;
export const FREE_FORM_WINDOW_SECS = 86_400;

export type FreeFormCheck =
  { ok: true; question: string; resolveAt: number } | { ok: false; error: string };

/** Clean the question and check the end date against the horizon bounds. */
export function validateFreeForm(question: string, endsAt: number, nowS: number): FreeFormCheck {
  const q = question.replace(/\s+/g, " ").trim();
  if (q.length < 10 || q.length > 300)
    return { ok: false, error: "Ask a question of 10 to 300 characters." };
  if (!Number.isInteger(endsAt)) return { ok: false, error: "Pick an end date." };
  const horizon = endsAt - nowS;
  if (horizon < FREE_FORM_MIN_HORIZON_SECS)
    return { ok: false, error: "The end date must be at least 1 hour ahead." };
  if (horizon > FREE_FORM_MAX_HORIZON_SECS)
    return { ok: false, error: "The end date can be at most 60 days ahead." };
  return { ok: true, question: q, resolveAt: endsAt };
}

/** The same question for the same end day twice returns the first draft. */
export function freeFormDedup(question: string, resolveAt: number): string {
  const normalized = question.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return createHash("sha256")
    .update(`free_form|${normalized}|${Math.floor(resolveAt / 86_400)}`)
    .digest("hex");
}
