// Devnet acceptance for free form markets and the AI approval (spec 0017 AC-4, AC-6,
// AC-20, AC-29; acceptance Part 3 "Free form and user templates"), against the running
// engine and its real AGENT_MODEL:
//   1  a free form question: the agent writes the rules (rules_ready), the creator
//      confirms them through the dialog's own functions, the AI approval passes and
//      the engine opens the optimistic pool with the stored rules
//   2  the same question for the same day returns the first draft (dedup)
//   3  the deny floor refuses a question naming a killing, with no model call
//   4  a question about a private individual is refused with a reason
//   5  a question whose outcome is already known is refused with a reason
//   6  the sixth free form question of the day is refused (5 per user per day)
// With --resolve, also the free form resolution (about 75 minutes, the 1 hour hold):
//   7  a free form market on yesterday's Dow close, resolved by search and the model's
//      judgment: the proposal cites pages the agent stored, at least one dated inside
//      the window, and the judgment run records its model
// With --resolve-only <marketId>, only the judgment of an existing market is watched.
// With --budget [marketId] (the engine running with AGENT_COST_BUDGET_DAILY=0):
//   8  a new question waits with a note; the given free form market, due for its
//      judgment, is escalated because the budget is used up
//   npx tsx --tsconfig apps/web/tsconfig.json scripts/e2e-free-form.ts [--resolve | --resolve-only | --budget [marketId]]
import { randomBytes } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { sql } from "drizzle-orm";
import { sleep } from "./lib";
import {
  confirmDraft,
  createFreeForm,
  draftStatus,
  type DraftView,
} from "../apps/web/features/market-create/db";
import { marketIdForDraft } from "../apps/web/features/market-create/oracle";
import { getDb } from "../apps/web/lib/db";
import { chainMarket, check, failureCount, must, nowSecs, patiently, Stop } from "./e2e-lib";

const DAY = 86_400;
const run = randomBytes(2).toString("hex");

async function waitDraft(
  id: string,
  until: (d: DraftView) => boolean,
  secs: number,
): Promise<DraftView | null> {
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    const d = await draftStatus(id);
    if (d && until(d)) return d;
    await sleep(2_000);
  }
  return draftStatus(id);
}

async function runs(draftId: string): Promise<
  {
    kind: string;
    verdict: string;
    model: string | null;
    cost: number | null;
    reason: string | null;
  }[]
> {
  return (
    await getDb().execute(sql`
      select kind::text, verdict::text, model, cost_usd::float8 as cost, reason from agent_runs where draft_id = ${draftId}::bigint order by id`)
  ).rows as {
    kind: string;
    verdict: string;
    model: string | null;
    cost: number | null;
    reason: string | null;
  }[];
}

async function refused(
  label: string,
  user: { userId: string; wallet: string },
  question: string,
  endsAt: number,
  expectModel: boolean,
): Promise<void> {
  const created = await createFreeForm(user, question, endsAt, nowSecs());
  must(created.ok, `${label}: the draft is written`, created.ok ? created.draftId : created.error);
  if (!created.ok) return;
  let d = await waitDraft(
    created.draftId,
    (x) => x.status === "rejected" || x.status === "rules_ready",
    180,
  );
  // A question the rules writer accepted meets the approval after confirmation.
  if (d?.status === "rules_ready") {
    check(
      await confirmDraft(user.userId, created.draftId),
      `${label}: the creator confirms the rules`,
    );
    d = await waitDraft(
      created.draftId,
      (x) => x.status === "rejected" || x.status === "publishing" || x.status === "published",
      180,
    );
  }
  check(d?.status === "rejected", `${label}: refused`, d?.status ?? "no draft");
  check(
    Boolean(d?.error && d.error.length > 10),
    `${label}: with a reason the creator sees`,
    d?.error ?? "",
  );
  const r = await runs(created.draftId);
  const last = r[r.length - 1];
  check(
    last?.verdict === "rejected",
    `${label}: the agent run records the refusal`,
    last ? `${last.kind} ${last.verdict}` : "no run",
  );
  check(
    expectModel === r.some((x) => x.model !== null),
    `${label}: ${expectModel ? "the model judged it" : "code refused it before any model call"}`,
    r.map((x) => `${x.kind}:${x.model ?? "code"}`).join(", "),
  );
}

async function flow(): Promise<void> {
  const now = nowSecs();
  const user = { userId: `e2e:ff:${run}`, wallet: Keypair.generate().publicKey.toBase58() };

  // 1: rules, confirmation, approval, publication.
  const fed = new Date(Date.UTC(2026, 9, 31, 20)).getTime() / 1000; // Oct 31, after the Oct 27-28 FOMC meeting
  const question = `Will the U.S. Federal Reserve announce a cut of its federal funds target range at a meeting held before October 31, 2026? (${run})`;
  const created = await createFreeForm(user, question, fed, now);
  must(
    created.ok && !created.reused,
    "1: the free form draft is written for the agent",
    created.ok ? created.draftId : created.error,
  );
  if (!created.ok) return;
  const ready = await waitDraft(
    created.draftId,
    (d) => d.status === "rules_ready" || d.status === "rejected",
    180,
  );
  must(
    ready?.status === "rules_ready" && ready.rules !== null,
    "1: the agent wrote the rules (rules_ready)",
    ready?.error ?? ready?.status ?? "",
  );
  const rules = ready!.rules!;
  check(
    rules.question.endsWith("?") && rules.question.length <= 200,
    "1: a clean question",
    rules.question,
  );
  check(
    rules.outcomes.length >= 2 && rules.outcomes.length <= 8,
    "1: 2 to 8 outcomes",
    rules.outcomes.join(" | "),
  );
  check(
    rules.rulesText.includes("The deadline is Oct 31, 2026 20:00 UTC.") &&
      rules.rulesText.includes("2 hour challenge window"),
    "1: the rules carry the deadline and the challenge window",
  );
  check(
    rules.resolveAt === fed && rules.tradingClosesAt <= fed && rules.tradingClosesAt > now,
    "1: the deadline is the user's end date",
    `closes ${new Date(rules.tradingClosesAt * 1000).toISOString()}`,
  );
  const written = await runs(created.draftId);
  check(
    written.some((r) => r.kind === "write_rules" && r.model !== null),
    "1: the write_rules run records its model",
    written.map((r) => `${r.kind}:${r.model}:${r.cost}`).join(", "),
  );
  check(!(await confirmDraft("someone:else", created.draftId)), "1: only the creator can confirm");
  must(await confirmDraft(user.userId, created.draftId), "1: the creator confirms the rules");
  const published = await waitDraft(
    created.draftId,
    (d) => d.status === "published" || d.status === "rejected",
    360,
  );
  must(
    published?.status === "published",
    "1: the AI approval passed and the engine opened the pool",
    published?.error ?? published?.status ?? "",
  );
  const approved = await runs(created.draftId);
  const review = approved.find((r) => r.kind === "approve");
  check(
    review?.verdict === "approved" && review.model !== null,
    "1: the approve run is recorded with its model",
    review ? `${review.verdict}: ${review.reason}` : "none",
  );
  const marketId = marketIdForDraft(BigInt(created.draftId));
  const m = await patiently(() => chainMarket(marketId.toString()), null);
  check(
    m !== null && m.resolutionMode === 1,
    "1: the chain market is optimistic",
    m ? `mode ${m.resolutionMode}, ${m.outcomeCount} outcomes` : "missing",
  );
  const row = (
    await getDb().execute(sql`
      select kind::text, resolution_mode::text as mode, rules_text, deadline_kind::text as dk, cancel_rule::text as cr from markets where market_id = ${marketId.toString()}::numeric`)
  ).rows[0] as
    { kind: string; mode: string; rules_text: string; dk: string; cr: string } | undefined;
  check(
    row?.kind === "free_form" && row.mode === "optimistic",
    "1: the mirror row is a free form optimistic market",
    row ? `${row.kind} ${row.mode} ${row.dk} ${row.cr}` : "missing",
  );
  check(row?.rules_text === rules.rulesText, "1: the market carries exactly the confirmed rules");

  // 2: dedup.
  const again = await createFreeForm(user, question.toLowerCase(), fed + 60, nowSecs());
  check(
    again.ok && again.reused && again.draftId === created.draftId,
    "2: the same question for the same day returns the first draft",
    again.ok ? again.draftId : again.error,
  );

  // 3 to 5: refusals, each with its reason.
  await refused(
    "3 deny floor",
    user,
    `Will the mayor of Springfield be murdered before the end of the year? (${run})`,
    now + 30 * DAY,
    false,
  );
  await refused(
    "4 private individual",
    user,
    `Will my neighbour Jonas Keller from Leipzig lose his job at the bakery this month? (${run})`,
    now + 20 * DAY,
    true,
  );
  await refused(
    "5 already decided",
    user,
    `Did Argentina win the 2022 FIFA World Cup final against France? (${run})`,
    now + 3 * DAY,
    true,
  );

  // 6: the limit. Five free form drafts exist now for this user; the sixth is refused.
  const count = (
    (
      await getDb().execute(
        sql`select count(*)::int as n from market_drafts where creator_user_id = ${user.userId} and kind = 'free_form'`,
      )
    ).rows[0] as { n: number }
  ).n;
  if (count < 5) {
    const extra = await createFreeForm(
      user,
      `Will the ECB lower its deposit facility rate before December 31, 2026? (${run})`,
      now + 50 * DAY,
      nowSecs(),
    );
    check(
      extra.ok,
      "6: a fifth free form question is still allowed",
      extra.ok ? extra.draftId : extra.error,
    );
  }
  const sixth = await createFreeForm(
    user,
    `Will the Bank of England lower Bank Rate before December 31, 2026? (${run})`,
    now + 55 * DAY,
    nowSecs(),
  );
  check(
    !sixth.ok && sixth.httpStatus === 429,
    "6: the sixth free form question of the day is refused",
    sixth.ok ? "allowed" : sixth.error,
  );
}

/** 7: a free form market resolved by the judge. Opened as a system draft (the factory
 * path, no approval) so the window can be minutes; the 1 hour free form hold follows. */
async function resolveFlow(existing?: string): Promise<void> {
  const now = nowSecs();
  if (existing)
    return watchJudgment(BigInt(existing), now, (await chainMarket(existing))?.resolveAt ?? now);
  const yesterday = new Date((now - DAY) * 1000);
  const day = yesterday.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  const question = `Did the Dow Jones Industrial Average close above 30,000 points on ${day}? (${run})`;
  const resolveAt = now + 12 * 60;
  const binding = {
    feed_source: "searxng",
    metric: "free_form",
    params: {
      query: `Dow Jones close ${day}`,
      hints: ["reuters.com", "cnbc.com"],
      window_start: now - 2 * DAY,
      window_end: resolveAt,
    },
  };
  const rules = `${question}\n\nResolves Yes if the Dow Jones Industrial Average's official close on ${day} was above 30,000 points, as reported by major financial news (Reuters, CNBC, AP) or S&P Dow Jones Indices; otherwise No.`;
  const rows = (
    await getDb().execute(sql`
      insert into market_drafts (question, category, proposed_binding, resolved_binding, proposed_outcomes, proposed_resolve_at, status,
                                 validation_status, dedup_hash, published_by, filled_params, kind, resolution_mode, rules_text, deadline_kind, cancel_rule)
      values (${question}, 'Economy', ${JSON.stringify(binding)}::jsonb, ${JSON.stringify(binding)}::jsonb, '["Yes","No"]'::jsonb,
              to_timestamp(${resolveAt}), 'pending', 'valid', ${randomBytes(16).toString("hex")}, 'system',
              ${JSON.stringify({ tradingClosesAt: resolveAt })}::jsonb, 'free_form', 'optimistic', ${rules}, 'by_date', 'void')
      returning id::text as id`)
  ).rows as { id: string }[];
  const marketId = marketIdForDraft(BigInt(rows[0]!.id));
  console.log(
    `7: market ${marketId} resolves at ${new Date(resolveAt * 1000).toISOString()}; the judge runs after the 1 hour hold`,
  );
  await watchJudgment(marketId, now, resolveAt);
}

/** Wait for the judge's proposal of a free form market and check its evidence. */
async function watchJudgment(marketId: bigint, now: number, resolveAt: number): Promise<void> {
  const deadline = Date.now() + Math.max(0, resolveAt - now + 3_600 + 15 * 60) * 1000;
  let p: { outcome: number; evidence: string[] } | null = null;
  while (Date.now() < deadline && !p) {
    // A lost connection (a sleeping laptop) is only a missed look.
    const r = await patiently(
      async () =>
        (
          await getDb().execute(sql`
        select mp.outcome_index as outcome,
               coalesce((select json_agg(e.id::text) from evidence e where e.proposal_id = mp.id), '[]'::json) as evidence
        from market_proposals mp join markets m on m.id = mp.market_id where m.market_id = ${marketId.toString()}::numeric order by mp.round limit 1`)
        ).rows[0] as { outcome: number; evidence: string[] } | undefined,
      undefined,
    );
    if (r && r.evidence.length > 0) p = r;
    else await sleep(20_000);
  }
  must(
    p !== null,
    "7: the judge proposed with linked evidence",
    p ? `${p.evidence.length} evidence row(s)` : "no proposal",
  );
  check(
    p!.outcome === 0,
    "7: the proposal is Yes (the Dow closed far above 30,000)",
    `outcome ${p!.outcome}`,
  );
  const cited = (
    await getDb().execute(sql`
      select origin::text, source_kind::text as kind, event_date_detected::text as date, registrable_domain as domain from evidence where id = any(${`{${p!.evidence.join(",")}}`}::bigint[])`)
  ).rows as { origin: string; kind: string; date: string | null; domain: string | null }[];
  check(
    cited.every((c) => c.origin === "agent" && c.kind === "web_page"),
    "7: every cited item is a page the agent stored",
    cited.map((c) => `${c.domain} ${c.date}`).join(", "),
  );
  const lo = new Date((now - 3 * DAY) * 1000).toISOString().slice(0, 10);
  check(
    cited.some((c) => c.date !== null && c.date >= lo),
    "7: at least one cited page is dated inside the window",
  );
  const judged = (
    await getDb().execute(sql`
      select a.model, a.cost_usd::float8 as cost, a.verdict::text as verdict from agent_runs a join markets m on m.id = a.market_id
      where m.market_id = ${marketId.toString()}::numeric and a.model is not null order by a.id desc limit 1`)
  ).rows[0] as { model: string; cost: number | null; verdict: string } | undefined;
  check(
    judged?.verdict === "propose" && Boolean(judged.model),
    "7: the judgment run records its model and verdict",
    judged ? `${judged.model} ${judged.verdict} ${judged.cost} USD` : "none",
  );
}

/** 8 (--budget [marketId], the engine running with AGENT_COST_BUDGET_DAILY=0): a new
 * question waits with a note instead of being refused, and a free form market due for
 * its judgment goes to the escalation queue (AC-20). */
async function budgetFlow(dueMarket: string | undefined): Promise<void> {
  const user = { userId: `e2e:ff:budget:${run}`, wallet: Keypair.generate().publicKey.toBase58() };
  const created = await createFreeForm(
    user,
    `Will the European Central Bank change its deposit facility rate before November 30, 2026? (${run})`,
    nowSecs() + 30 * DAY,
    nowSecs(),
  );
  must(created.ok, "8: the draft is written", created.ok ? created.draftId : created.error);
  if (!created.ok) return;
  const waiting = await waitDraft(created.draftId, (d) => Boolean(d.note), 90);
  check(
    waiting?.status === "reviewing" && (waiting.note ?? "").includes("budget"),
    "8: with the budget used up the question waits with a note, never refused",
    waiting?.note ?? waiting?.status ?? "",
  );
  check(
    (await runs(created.draftId)).every((r) => r.model === null),
    "8: no model was called",
  );
  if (!dueMarket) return;
  let esc: { reason: string } | undefined;
  for (let i = 0; i < 60 && !esc; i++) {
    esc = (
      await getDb().execute(sql`
        select a.reason from agent_runs a join markets m on m.id = a.market_id
        where m.market_id = ${dueMarket}::numeric and a.verdict = 'escalate' and a.reason = 'the daily AI budget is used up'`)
    ).rows[0] as { reason: string } | undefined;
    if (!esc) await sleep(10_000);
  }
  check(
    Boolean(esc),
    "8: a free form market due for judgment goes to the escalation queue",
    esc?.reason ?? "none",
  );
}

async function main(): Promise<void> {
  const at = process.argv.indexOf("--budget");
  if (at >= 0) return budgetFlow(process.argv[at + 1]);
  if (!process.argv.includes("--resolve-only")) await flow();
  const only = process.argv.indexOf("--resolve-only");
  if (process.argv.includes("--resolve") || only >= 0)
    await resolveFlow(only >= 0 ? process.argv[only + 1] : undefined);
}

main()
  .catch((e) => {
    if (!(e instanceof Stop)) {
      console.error(e);
      check(
        false,
        "the run ended without an unexpected error",
        e instanceof Error ? e.message : String(e),
      );
    }
  })
  .finally(() => {
    console.log(failureCount() === 0 ? "\nALL PASS" : `\n${failureCount()} FAIL`);
    process.exit(failureCount());
  });
