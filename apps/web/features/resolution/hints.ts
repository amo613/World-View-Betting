// User hints (spec 0017 AC-21, AC-6): a signed in user hands the agent a link that
// proves a result. The link becomes an `evidence` row (origin `user_hint`, status
// `pending`, the submitter's wallet); the engine fetches it behind its SSRF guard,
// extracts and date checks it, and the agent evaluates the market again within
// HINT_CHECK_SECS. Per user: 10 hints per hour, at most 3 per market.
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

export const HINTS_PER_HOUR = 10;
export const HINTS_PER_MARKET = 3;

/** A link the engine may fetch: http or https, a host, no credentials, not too long. */
export function hintUrl(raw: string): URL | null {
  if (raw.length > 2_000) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (
    (u.protocol !== "http:" && u.protocol !== "https:") ||
    !u.hostname ||
    u.username ||
    u.password
  )
    return null;
  return u;
}

export type HintResult =
  | { ok: true; evidenceId: string }
  | { ok: false; httpStatus: 400 | 404 | 409 | 429; error: string };

export async function submitHint(
  user: { userId: string; wallet: string | null },
  marketId: string,
  raw: string,
): Promise<HintResult> {
  const url = hintUrl(raw);
  if (!url) return { ok: false, httpStatus: 400, error: "Give a full http or https link." };
  if (!user.wallet)
    return { ok: false, httpStatus: 400, error: "No wallet on this account yet. Sign in again." };
  const wallet = user.wallet;
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hints:${user.userId}`}))`);
    const m = (
      await tx.execute(sql`
        select id::text as id, resolution_mode::text as mode, status::text as status from markets where market_id = ${marketId}::numeric`)
    ).rows as { id: string; mode: string; status: string }[];
    const market = m[0];
    if (!market) return { ok: false, httpStatus: 404, error: "No such market." };
    if (market.mode !== "optimistic" || market.status === "resolved" || market.status === "voided")
      return {
        ok: false,
        httpStatus: 409,
        error: "This market takes no hints: it resolves from its data or is already final.",
      };
    const counts = (
      await tx.execute(sql`
        select count(*) filter (where created_at > now() - interval '1 hour')::int as hour,
               count(*) filter (where market_id = ${market.id}::bigint)::int as market
        from evidence where origin = 'user_hint' and submitted_by_wallet = ${wallet}`)
    ).rows as { hour: number; market: number }[];
    if ((counts[0]?.hour ?? 0) >= HINTS_PER_HOUR)
      return {
        ok: false,
        httpStatus: 429,
        error: `You can send ${HINTS_PER_HOUR} links per hour.`,
      };
    if ((counts[0]?.market ?? 0) >= HINTS_PER_MARKET)
      return {
        ok: false,
        httpStatus: 429,
        error: `You can send ${HINTS_PER_MARKET} links per market.`,
      };
    const row = (
      await tx.execute(sql`
        insert into evidence (market_id, origin, submitted_by_wallet, url, source_kind, review_status)
        values (${market.id}::bigint, 'user_hint', ${wallet}, ${url.toString()}, 'web_page', 'pending')
        returning id::text as id`)
    ).rows as { id: string }[];
    return { ok: true, evidenceId: row[0]!.id };
  });
}
