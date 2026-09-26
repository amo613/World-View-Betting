// Server side of guided market creation (spec 0009): a create request becomes a
// validated draft that the engine's agent reviews (spec 0017 AC-29,
// apps/engine/src/agent/drafts.rs) and, once approved, publishes on chain
// (apps/engine/src/publish.rs); the creator polls its status. A free form question
// gets its rules written by the agent first and waits for its creator's confirmation. The API routes and
// scripts/e2e.ts both call these, so the acceptance run drives exactly what the
// dialog does.
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { eventById } from "@/features/events/db";
import {
  EVENT_TEMPLATES,
  isEventTemplate,
  placeOf,
  validateEvent,
  type EventTemplateId,
} from "./events";
import {
  FREE_FORM_MAX_PER_DAY,
  FREE_FORM_WINDOW_SECS,
  freeFormDedup,
  validateFreeForm,
} from "./free-form";
import type { DraftRules } from "./types";
import {
  COMMUNITY_MAX_CREATES,
  COMMUNITY_WINDOW_SECS,
  ORACLE_TEMPLATES,
  findDuplicate,
  isOracleTemplate,
  marketIdForDraft,
  validateCreate,
  type OpenMarket,
  type OracleTemplateId,
} from "./oracle";

/** The first market id the engine gives a draft (publish.rs MARKET_ID_BASE). */
const MARKET_ID_BASE = marketIdForDraft(0n);

export interface CreateRequest {
  template: OracleTemplateId | EventTemplateId;
  name: string;
  latitude: number;
  longitude: number;
  threshold: number;
  /** A range market's 2..7 boundaries (3..8 outcomes); absent for yes/no. */
  boundaries?: number[];
  horizonSecs: number;
  /** An event market's scheduled event and counted word (spec 0017 AC-3, AC-7). */
  eventId?: string;
  word?: string;
  /** The typed fields and the deadline of the other event templates (events.ts). */
  values?: Record<string, string>;
  horizonDays?: number;
}

/** reviewing: the AI approval runs (or the agent writes free form rules);
 * rules_ready: a free form draft waits for its creator to confirm the rules. */
export type DraftState = "reviewing" | "rules_ready" | "publishing" | "published" | "rejected";

export type CreateResult =
  | {
      ok: true;
      draftId: string;
      marketId: string;
      status: DraftState;
      question: string;
      reused: boolean;
    }
  | { ok: false; httpStatus: 400 | 422 | 429; error: string };

export const stateOf = (s: string): DraftState =>
  s === "published"
    ? "published"
    : s === "rejected"
      ? "rejected"
      : s === "approved"
        ? "publishing"
        : s === "rules_ready"
          ? "rules_ready"
          : "reviewing";

/** Validate the request against its template and write the draft for review, rate
 * limited per user under an advisory lock. `wallet` null falls back to the wallet on
 * the user's row; the creator share is paid to it on chain (spec 0011). */
export async function createDraft(
  user: { userId: string; wallet: string | null },
  b: CreateRequest,
  nowS: number,
): Promise<CreateResult> {
  const db = getDb();
  let wallet = user.wallet;
  if (!wallet) {
    const rows = (await db.execute(sql`select wallet_pubkey from users where id = ${user.userId}`))
      .rows as { wallet_pubkey: string }[];
    wallet = rows[0]?.wallet_pubkey ?? null;
  }
  if (!wallet)
    return { ok: false, httpStatus: 400, error: "No wallet on this account yet. Sign in again." };

  // A template with a fixed subject sits at its own place, never the client's (spec 0017 map placement).
  const eventTemplate = isEventTemplate(b.template) ? EVENT_TEMPLATES[b.template] : null;
  const place = isOracleTemplate(b.template) ? ORACLE_TEMPLATES[b.template].place : undefined;
  if (place) b = { ...b, name: place.name, latitude: place.latitude, longitude: place.longitude };
  // An event market sits at its event's place, else in its country's capital, else Washington.
  const event = b.eventId && /^\d+$/.test(b.eventId) ? await eventById(b.eventId) : null;
  if (event)
    b = {
      ...b,
      name: event.title,
      latitude: event.latitude ?? 38.8977,
      longitude: event.longitude ?? -77.0365,
    };
  // A price market needs the instrument and its live price (the threshold band sits around it).
  let name = b.name;
  let label: string | undefined;
  let kind: "stock" | "crypto" | undefined;
  let price: number | null = null;
  let instrumentId: string | null = null;
  if (b.template === "quotes") {
    const rows = (
      await db.execute(sql`
        select i.id::text as id, i.symbol, i.name, i.kind, q.price::float8 as price from instruments i
        left join lateral (select price from quotes where instrument_id = i.id order by time desc limit 1) q on true
        where i.active and (lower(i.symbol) = lower(${b.name}) or lower(i.yahoo_symbol) = lower(${b.name})) limit 1`)
    ).rows as { id: string; symbol: string; name: string; kind: string; price: number | null }[];
    const inst = rows[0];
    if (!inst) return { ok: false, httpStatus: 422, error: "Unknown instrument." };
    name = inst.symbol;
    label = inst.name;
    kind = inst.kind === "stock" ? "stock" : "crypto";
    price = inst.price;
    instrumentId = inst.id;
  }

  const v = eventTemplate
    ? validateEvent(
        {
          template: b.template as EventTemplateId,
          values: b.values ?? {},
          horizonDays: b.horizonDays,
          eventId: b.eventId,
        },
        nowS,
        event,
      )
    : validateCreate(
        { ...b, template: b.template as OracleTemplateId, name, label, kind },
        nowS,
        price,
        event,
      );
  if (!v.ok) return { ok: false, httpStatus: 422, error: v.error };
  // An event template's market sits where its subject is, or in the world list.
  const at = eventTemplate
    ? placeOf(eventTemplate, event, b.values ?? {})
    : { latitude: b.latitude, longitude: b.longitude };

  // An open market that already asks this about this place opens instead (spec 0019
  // AC-11): same source and subject, within the source's radius and the horizon.
  if (!eventTemplate && !v.event && at) {
    const open = (
      await db.execute(sql`
      select m.market_id::text as "marketId", m.question, ob.feed_source as "feedSource", ob.metric,
             ob.params->>'query' as query, m.latitude::float8 as latitude, m.longitude::float8 as longitude,
             extract(epoch from m.resolve_at)::bigint as "resolveAt",
             extract(epoch from m.trading_closes_at)::bigint as "tradingClosesAt"
      from markets m join oracle_bindings ob on ob.market_id = m.id
      where m.status = 'open' and ob.feed_source = ${v.binding.feed_source}
        and m.market_id >= ${MARKET_ID_BASE.toString()}::numeric and m.trading_closes_at > now()`)
    ).rows as (Omit<OpenMarket, "resolveAt" | "tradingClosesAt"> & {
      resolveAt: string | number;
      tradingClosesAt: string | number;
    })[];
    const dup = findDuplicate(
      v.binding,
      at,
      v.resolveAt,
      b.horizonSecs,
      nowS,
      open.map((m) => ({
        ...m,
        resolveAt: Number(m.resolveAt),
        tradingClosesAt: Number(m.tradingClosesAt),
      })),
    );
    if (dup)
      return {
        ok: true,
        draftId: (BigInt(dup.marketId) - MARKET_ID_BASE).toString(),
        marketId: dup.marketId,
        status: "published",
        question: dup.question,
        reused: true,
      };
  }

  // The same market twice (same template, subject, threshold and resolve hour) returns the first.
  const dedup = createHash("sha256")
    .update(
      [
        b.template,
        name.toLowerCase(),
        b.boundaries ? b.boundaries.join(",") : b.threshold,
        event ? `${event.id}:${(b.word ?? "").trim().toLowerCase()}` : "",
        eventTemplate
          ? `${JSON.stringify(Object.entries(b.values ?? {}).sort())}:${b.horizonDays ?? ""}`
          : "",
        Math.floor(v.resolveAt / 3_600),
        b.latitude.toFixed(1),
        b.longitude.toFixed(1),
      ].join("|"),
    )
    .digest("hex");
  const filled = {
    template: b.template,
    name,
    threshold: b.threshold,
    boundaries: b.boundaries ?? null,
    horizonSecs: b.horizonSecs,
    latitude: at?.latitude ?? null,
    longitude: at?.longitude ?? null,
    tradingClosesAt: v.tradingClosesAt,
    instrumentId,
  };

  const result = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`market-create:${user.userId}`}))`,
    );
    await tx.execute(sql`
      insert into users (id, wallet_pubkey) values (${user.userId}, ${wallet}) on conflict (id) do update set wallet_pubkey = excluded.wallet_pubkey`);
    const existing = (
      await tx.execute(sql`
      select id::text as id, status::text as status, question from market_drafts where dedup_hash = ${dedup} and status <> 'rejected' order by id desc limit 1`)
    ).rows as { id: string; status: string; question: string }[];
    if (existing[0])
      return {
        draftId: existing[0].id,
        status: existing[0].status,
        question: existing[0].question,
        reused: true,
      };
    // A creation counts only while it is on its way or live (a rejected one gives the slot back).
    const recent = (
      await tx.execute(sql`
      select count(*)::int as n from market_drafts
      where creator_user_id = ${user.userId} and status <> 'rejected' and kind is distinct from 'free_form'
        and created_at > now() - make_interval(secs => ${COMMUNITY_WINDOW_SECS})`)
    ).rows as { n: number }[];
    if ((recent[0]?.n ?? 0) >= COMMUNITY_MAX_CREATES) return null;
    // An event market resolves by proposal under its rules (spec 0017 AC-2).
    const ev = v.event;
    const inserted = (
      await tx.execute(sql`
      insert into market_drafts (question, category, proposed_binding, resolved_binding, proposed_outcomes, proposed_location, proposed_resolve_at,
                                 status, validation_status, dedup_hash, published_by, filled_params, creator_user_id,
                                 kind, resolution_mode, rules_text, deadline_kind, cancel_rule, scheduled_event_id)
      values (${v.question}, ${v.category}, ${JSON.stringify(v.binding)}::jsonb, ${JSON.stringify(v.binding)}::jsonb, ${JSON.stringify(v.outcomes)}::jsonb,
              ${JSON.stringify(at ? { latitude: at.latitude, longitude: at.longitude } : {})}::jsonb, to_timestamp(${v.resolveAt}),
              'pending', 'valid', ${dedup}, 'community', ${JSON.stringify(filled)}::jsonb, ${user.userId},
              ${ev?.kind ?? null}::market_kind, ${ev ? "optimistic" : "direct"}::resolution_mode, ${ev?.rulesText ?? null},
              ${ev?.deadlineKind ?? null}::deadline_kind, ${ev?.cancelRule ?? null}::cancel_rule, ${event ? event.id : null}::bigint)
      returning id::text as id`)
    ).rows as { id: string }[];
    return { draftId: inserted[0]!.id, status: "pending", question: v.question, reused: false };
  });

  if (!result)
    return {
      ok: false,
      httpStatus: 429,
      error: `You can create ${COMMUNITY_MAX_CREATES} markets per day.`,
    };
  return {
    ok: true,
    draftId: result.draftId,
    marketId: marketIdForDraft(BigInt(result.draftId)).toString(),
    status: stateOf(result.status),
    question: result.question,
    reused: result.reused,
  };
}

export interface DraftView {
  status: DraftState;
  marketId: string;
  /** Why it was rejected (the approval's reason or the publish error). */
  error: string | null;
  /** A note while it waits (the review budget), else null. */
  note: string | null;
  rules: DraftRules | null;
}

/** A community draft's status (spec 0009 AC-7): its creator polls it, and so does a
 * second user whose identical create returned it (the dedup hit). AI drafts (no
 * creator) are not shown; null when there is no such community draft. */
export async function draftStatus(id: string): Promise<DraftView | null> {
  const rows = (
    await getDb().execute(
      sql`select status::text as status, publish_error, approval_reason, question, rules_text, proposed_outcomes,
                 extract(epoch from proposed_resolve_at)::bigint as resolve_at,
                 (filled_params->>'tradingClosesAt')::bigint as closes_at, proposed_location->>'name' as place
          from market_drafts where id = ${id}::bigint and creator_user_id is not null`,
    )
  ).rows as {
    status: string;
    publish_error: string | null;
    approval_reason: string | null;
    question: string;
    rules_text: string | null;
    proposed_outcomes: string[] | null;
    resolve_at: string | null;
    closes_at: string | null;
    place: string | null;
  }[];
  const d = rows[0];
  if (!d) return null;
  const status = stateOf(d.status);
  const resolveAt = Number(d.resolve_at ?? 0);
  return {
    status,
    marketId: marketIdForDraft(BigInt(id)).toString(),
    error: status === "rejected" ? (d.approval_reason ?? d.publish_error) : null,
    note: status === "reviewing" ? d.approval_reason : null,
    rules:
      status === "rules_ready" && d.rules_text
        ? {
            question: d.question,
            rulesText: d.rules_text,
            outcomes: d.proposed_outcomes ?? ["Yes", "No"],
            resolveAt,
            tradingClosesAt: Number(d.closes_at ?? resolveAt),
            place: d.place || null,
          }
        : null,
  };
}

/** Write a free form draft for the agent (spec 0017 AC-4), at most 5 per user a day
 * (AC-6, every attempt counts: each one costs a model call). */
export async function createFreeForm(
  user: { userId: string; wallet: string | null },
  question: string,
  endsAt: number,
  nowS: number,
): Promise<CreateResult> {
  const v = validateFreeForm(question, endsAt, nowS);
  if (!v.ok) return { ok: false, httpStatus: 422, error: v.error };
  const db = getDb();
  let wallet = user.wallet;
  if (!wallet) {
    const rows = (await db.execute(sql`select wallet_pubkey from users where id = ${user.userId}`))
      .rows as { wallet_pubkey: string }[];
    wallet = rows[0]?.wallet_pubkey ?? null;
  }
  if (!wallet)
    return { ok: false, httpStatus: 400, error: "No wallet on this account yet. Sign in again." };
  const dedup = freeFormDedup(v.question, v.resolveAt);
  const result = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`market-create:${user.userId}`}))`,
    );
    await tx.execute(sql`
      insert into users (id, wallet_pubkey) values (${user.userId}, ${wallet}) on conflict (id) do update set wallet_pubkey = excluded.wallet_pubkey`);
    const existing = (
      await tx.execute(sql`
      select id::text as id, status::text as status, question from market_drafts where dedup_hash = ${dedup} and status <> 'rejected' order by id desc limit 1`)
    ).rows as { id: string; status: string; question: string }[];
    if (existing[0])
      return {
        draftId: existing[0].id,
        status: existing[0].status,
        question: existing[0].question,
        reused: true,
      };
    const recent = (
      await tx.execute(sql`
      select count(*)::int as n from market_drafts
      where creator_user_id = ${user.userId} and kind = 'free_form' and created_at > now() - make_interval(secs => ${FREE_FORM_WINDOW_SECS})`)
    ).rows as { n: number }[];
    if ((recent[0]?.n ?? 0) >= FREE_FORM_MAX_PER_DAY) return null;
    const inserted = (
      await tx.execute(sql`
      insert into market_drafts (question, user_question, kind, resolution_mode, proposed_resolve_at, status, validation_status,
                                 dedup_hash, published_by, creator_user_id)
      values (${v.question}, ${v.question}, 'free_form', 'optimistic', to_timestamp(${v.resolveAt}), 'pending', 'unvalidated',
              ${dedup}, 'community', ${user.userId})
      returning id::text as id`)
    ).rows as { id: string }[];
    return { draftId: inserted[0]!.id, status: "pending", question: v.question, reused: false };
  });
  if (!result)
    return {
      ok: false,
      httpStatus: 429,
      error: `You can ask ${FREE_FORM_MAX_PER_DAY} free form questions per day.`,
    };
  return {
    ok: true,
    draftId: result.draftId,
    marketId: marketIdForDraft(BigInt(result.draftId)).toString(),
    status: stateOf(result.status),
    question: result.question,
    reused: result.reused,
  };
}

/** The creator confirms the agent's rules: the draft goes to the AI approval. */
export async function confirmDraft(userId: string, id: string): Promise<boolean> {
  const rows = (
    await getDb().execute(
      sql`update market_drafts set status = 'pending' where id = ${id}::bigint and creator_user_id = ${userId} and status = 'rules_ready' returning id`,
    )
  ).rows;
  return rows.length === 1;
}
