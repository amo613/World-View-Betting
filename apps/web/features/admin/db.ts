// Postgres access for the admin console (spec 0015): the market browser, the
// chat/market report and flagged-resolution/draft queues, the moderation
// audit log, and the user flags. Kept apart from the route handlers (Clean
// Architecture: this is the adapter; `authz.ts`/`lifecycle.ts`/`queue.ts`/
// `audit.ts` are the pure domain). On-chain effects (suspend_market's actual
// program call, the treasury withdraw, update_config, oracle rotation) are
// not wired from apps/web yet — this writes the off-chain mirror and the
// audit row now and notes the chain call as wired at deploy, the same
// "Prepared X… wires at deploy" seam `app/page.tsx` already uses for trades.
import { and, desc, eq, sql } from "drizzle-orm";
import { fromE6 } from "@gev/domain/program";
import {
  chatMessages,
  chatReports,
  markets,
  marketDrafts,
  marketReports,
  moderationActions,
  resolutions,
  users,
  type Database,
} from "@gev/db";
import type {
  AdminMarketRow,
  AdminUser,
  ChatReportRow,
  DisputeQueueRow,
  DraftMonitorRow,
  EscalationRow,
  FlaggedResolutionRow,
  MarketReportRow,
  MarketStatus,
  ModerationAction,
  ModerationActionRow,
  ModerationTarget,
} from "./types";

export async function getUserById(db: Database, id: string): Promise<AdminUser | null> {
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    walletPubkey: row.walletPubkey,
    handle: row.handle,
    isAdmin: row.isAdmin,
    isBanned: row.isBanned,
  };
}

export async function countAdmins(db: Database): Promise<number> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.isAdmin, true));
  return rows.length;
}

export async function setUserFlags(
  db: Database,
  userId: string,
  patch: Partial<{ isAdmin: boolean; isBanned: boolean }>,
): Promise<void> {
  await db.update(users).set(patch).where(eq(users.id, userId));
}

// --- Markets ---

export async function listMarkets(db: Database, limit = 200): Promise<AdminMarketRow[]> {
  const rows = await db
    .select({
      id: markets.id,
      question: markets.question,
      category: markets.category,
      status: markets.status,
      isAi: markets.isAi,
      totalVolume: markets.totalVolume,
      createdAt: markets.createdAt,
    })
    .from(markets)
    .orderBy(desc(markets.createdAt))
    .limit(limit);

  return rows.map((m) => ({
    id: m.id.toString(),
    question: m.question,
    category: m.category,
    status: m.status,
    source: m.isAi ? "ai" : "community",
    totalVolume: fromE6(m.totalVolume ?? "0"),
    createdAt: m.createdAt.toISOString(),
  }));
}

export async function getMarketStatus(
  db: Database,
  marketId: bigint,
): Promise<MarketStatus | null> {
  const rows = await db
    .select({ status: markets.status })
    .from(markets)
    .where(eq(markets.id, marketId))
    .limit(1);
  return rows[0]?.status ?? null;
}

/** The chain id of a market row (the engine's admin endpoints act by it). */
export async function chainMarketId(db: Database, marketId: bigint): Promise<string | null> {
  const rows = await db
    .select({ id: markets.marketId })
    .from(markets)
    .where(eq(markets.id, marketId))
    .limit(1);
  return rows[0]?.id === null || rows[0]?.id === undefined ? null : String(rows[0].id);
}

/** Sets the off-chain mirror's status once the engine confirmed the chain action
 * (the indexer writes the same from the chain events). */
export async function setMarketStatus(
  db: Database,
  marketId: bigint,
  status: MarketStatus,
): Promise<void> {
  await db.update(markets).set({ status }).where(eq(markets.id, marketId));
}

// --- Audit ---

export interface AuditInput {
  actorUserId: string;
  targetType: ModerationTarget;
  targetId: string | null;
  action: ModerationAction;
  reason: string;
  detail?: unknown;
}

export async function writeAudit(db: Database, input: AuditInput): Promise<string> {
  const inserted = await db
    .insert(moderationActions)
    .values({
      actorUserId: input.actorUserId,
      targetType: input.targetType,
      targetId: input.targetId,
      action: input.action,
      reason: input.reason,
      detail: input.detail ?? null,
    })
    .returning({ id: moderationActions.id });
  const row = inserted[0];
  if (!row) throw new Error("moderation_actions insert returned no row");
  return row.id.toString();
}

export async function listAuditLog(db: Database, limit = 200): Promise<ModerationActionRow[]> {
  const rows = await db
    .select()
    .from(moderationActions)
    .orderBy(desc(moderationActions.id))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id.toString(),
    actorUserId: r.actorUserId,
    targetType: r.targetType,
    targetId: r.targetId,
    action: r.action,
    reason: r.reason,
    detail: r.detail,
    createdAt: r.createdAt.toISOString(),
  }));
}

// --- Chat moderation ---

export async function hideMessage(db: Database, messageId: bigint, adminId: string): Promise<void> {
  await db
    .update(chatMessages)
    .set({ isDeleted: true, deletedBy: adminId })
    .where(eq(chatMessages.id, messageId));
}

export async function listChatReports(db: Database, limit = 100): Promise<ChatReportRow[]> {
  const rows = await db
    .select({
      id: chatReports.id,
      messageId: chatReports.messageId,
      reporterUserId: chatReports.reporterUserId,
      reason: chatReports.reason,
      status: chatReports.status,
      createdAt: chatReports.createdAt,
      messageBody: chatMessages.body,
    })
    .from(chatReports)
    .innerJoin(chatMessages, eq(chatReports.messageId, chatMessages.id))
    .orderBy(desc(chatReports.id))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id.toString(),
    messageId: r.messageId.toString(),
    messageBody: r.messageBody,
    reporterUserId: r.reporterUserId,
    reason: r.reason,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Resolves every still-open report on this message as "actioned", linked to
 * the moderation action that hid it (spec 0013's report state transition). */
export async function resolveChatReportsForMessage(
  db: Database,
  messageId: bigint,
  resolvedBy: string,
  resolutionActionId: bigint,
): Promise<void> {
  await db
    .update(chatReports)
    .set({ status: "actioned", resolvedBy, resolutionActionId })
    .where(and(eq(chatReports.messageId, messageId), eq(chatReports.status, "open")));
}

// --- Market reports (symmetric to chat reports, spec 0015 AC-5) ---

export type ReportOutcome = { ok: true; id: string } | { ok: false; reason: "duplicate" };

export async function reportMarket(
  db: Database,
  marketId: bigint,
  reporterUserId: string,
  reason: string | null,
): Promise<ReportOutcome> {
  try {
    const inserted = await db
      .insert(marketReports)
      .values({ marketId, reporterUserId, reason })
      .returning({ id: marketReports.id });
    const row = inserted[0];
    if (!row) throw new Error("market_reports insert returned no row");
    return { ok: true, id: row.id.toString() };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, reason: "duplicate" };
    throw err;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

export async function listMarketReports(db: Database, limit = 100): Promise<MarketReportRow[]> {
  const rows = await db
    .select({
      id: marketReports.id,
      marketId: marketReports.marketId,
      reporterUserId: marketReports.reporterUserId,
      reason: marketReports.reason,
      status: marketReports.status,
      createdAt: marketReports.createdAt,
      question: markets.question,
    })
    .from(marketReports)
    .innerJoin(markets, eq(marketReports.marketId, markets.id))
    .orderBy(desc(marketReports.id))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id.toString(),
    marketId: r.marketId.toString(),
    marketQuestion: r.question,
    reporterUserId: r.reporterUserId,
    reason: r.reason,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Resolves every still-open report on this market as "actioned", linked to
 * the moderation action that suspended or voided it (spec 0015 AC-5). */
export async function resolveMarketReportsForMarket(
  db: Database,
  marketId: bigint,
  resolvedBy: string,
  resolutionActionId: bigint,
): Promise<void> {
  await db
    .update(marketReports)
    .set({ status: "actioned", resolvedBy, resolutionActionId })
    .where(and(eq(marketReports.marketId, marketId), eq(marketReports.status, "open")));
}

// --- Flagged resolutions and draft monitoring (spec 0015 AC-4) ---

export async function listFlaggedResolutions(
  db: Database,
  limit = 100,
): Promise<FlaggedResolutionRow[]> {
  const rows = await db
    .select({
      marketId: resolutions.marketId,
      question: markets.question,
      flagReason: resolutions.flagReason,
      observedAt: resolutions.observedAt,
    })
    .from(resolutions)
    .innerJoin(markets, eq(resolutions.marketId, markets.id))
    .where(eq(resolutions.flagged, true))
    .limit(limit);

  return rows.map((r) => ({
    marketId: r.marketId.toString(),
    question: r.question,
    flagReason: r.flagReason,
    observedAt: r.observedAt ? r.observedAt.toISOString() : null,
  }));
}

/** Approve clears the hold; void is the spec 0007 refund path (its on-chain
 * leg wires at deploy, same as market suspend/void above). */
export async function clearResolutionFlag(db: Database, marketId: bigint): Promise<void> {
  await db.update(resolutions).set({ flagged: false }).where(eq(resolutions.marketId, marketId));
}

export async function listDrafts(db: Database, limit = 100): Promise<DraftMonitorRow[]> {
  const rows = await db
    .select({
      id: marketDrafts.id,
      question: marketDrafts.question,
      status: marketDrafts.status,
      validationStatus: marketDrafts.validationStatus,
      createdAt: marketDrafts.createdAt,
    })
    .from(marketDrafts)
    .orderBy(desc(marketDrafts.id))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id.toString(),
    question: r.question,
    status: r.status,
    validationStatus: r.validationStatus,
    createdAt: r.createdAt.toISOString(),
  }));
}

// --- Optimistic resolution queues (spec 0017 AC-23) ---

/** Disputed proposals awaiting the admin, oldest first, with their evidence and the
 * agent run behind the proposal. A dispute voids by itself `disputeTimeoutSecs` after
 * it was raised (AC-18); the alarms come from the engine (market_disputes.alarm_level). */
export async function listDisputes(
  db: Database,
  disputeTimeoutSecs: number,
): Promise<DisputeQueueRow[]> {
  const rows = (
    await db.execute(sql`
      select m.id::text as market_db_id, m.market_id::text as market_id, m.question,
             (select coalesce(json_agg(o.label order by o.outcome_index), '[]'::json) from market_outcomes o where o.market_id = m.id) as labels,
             p.round, p.outcome_index as outcome, p.observed_value::text as value, p.bond_amount::text as bond,
             d.bond_amount::text as dispute_bond, d.disputer_pubkey as disputer, d.reason,
             extract(epoch from d.disputed_at)::bigint as disputed_at, d.alarm_level,
             (select count(*)::int from evidence e where e.market_id = m.id) as evidence_count,
             (select coalesce(json_agg(x), '[]'::json) from (
                select e.title, e.url, e.excerpt, e.review_status::text as status from evidence e
                where e.market_id = m.id order by (e.proposal_id = p.id) desc nulls last, e.created_at desc limit 10) x) as evidence,
             (select row_to_json(r) from (
                select a.kind::text as kind, a.verdict::text as verdict, a.reason, a.counts, a.prompt, a.response
                from agent_runs a where a.id = p.agent_run_id) r) as agent_run
      from market_disputes d
      join market_proposals p on p.id = d.proposal_id
      join markets m on m.id = p.market_id
      where d.decision is null and p.status = 'disputed'
      order by d.disputed_at asc`)
  ).rows as {
    market_db_id: string;
    market_id: string;
    question: string;
    labels: string[];
    round: number;
    outcome: number;
    value: string;
    bond: string | null;
    dispute_bond: string | null;
    disputer: string;
    reason: string | null;
    disputed_at: string | number;
    alarm_level: number;
    evidence_count: number;
    evidence: DisputeQueueRow["evidence"];
    agent_run: DisputeQueueRow["agentRun"];
  }[];
  return rows.map((r) => ({
    marketDbId: r.market_db_id,
    marketId: r.market_id,
    question: r.question,
    outcomeLabels: r.labels,
    round: r.round,
    proposedOutcome: r.outcome,
    observedValue: r.value,
    bond: r.bond ?? "0",
    disputeBond: r.dispute_bond ?? "0",
    disputer: r.disputer,
    reason: r.reason,
    disputedAt: Number(r.disputed_at),
    alarmLevel: r.alarm_level,
    expiresAt: Number(r.disputed_at) + disputeTimeoutSecs,
    evidenceCount: r.evidence_count,
    evidence: r.evidence,
    agentRun: r.agent_run,
  }));
}

/** Optimistic markets without a live proposal whose latest agent verdict asks for a
 * human: sources disagree, or an escalation (no evidence at half the grace, a hint
 * without corroboration, the daily budget used up). */
export async function listEscalations(db: Database): Promise<EscalationRow[]> {
  const rows = (
    await db.execute(sql`
      select m.id::text as market_db_id, m.market_id::text as market_id, m.question, m.kind::text as kind,
             extract(epoch from m.resolve_at)::bigint as resolve_at,
             (select coalesce(json_agg(o.label order by o.outcome_index), '[]'::json) from market_outcomes o where o.market_id = m.id) as labels,
             a.reason, extract(epoch from a.started_at)::bigint as since
      from markets m
      join lateral (
        select verdict, reason, started_at from agent_runs where market_id = m.id and verdict in ('sources_disagree', 'escalate', 'propose')
        order by started_at desc limit 1) a on true
      where m.resolution_mode = 'optimistic' and m.status in ('open', 'suspended', 'closed')
        and a.verdict in ('sources_disagree', 'escalate')
        and not exists (select 1 from market_proposals p where p.market_id = m.id and p.status in ('in_challenge', 'disputed'))
      order by a.started_at asc`)
  ).rows as {
    market_db_id: string;
    market_id: string;
    question: string;
    kind: string | null;
    resolve_at: string | number;
    labels: string[];
    reason: string | null;
    since: string | number;
  }[];
  return rows.map((r) => ({
    marketDbId: r.market_db_id,
    marketId: r.market_id,
    question: r.question,
    outcomeLabels: r.labels,
    kind: r.kind,
    resolveAt: Number(r.resolve_at),
    reason: r.reason,
    since: Number(r.since),
  }));
}
