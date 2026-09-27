// The admin side of the OSINT channel list (spec 0021 AC-1, AC-2, AC-17, AC-21): the
// rows behind the Channels tab and the writes the admin routes run inside
// `runAdminAction` (gate, reason, audit). The engine picks every change up on its next
// fetch cycle; a resume also clears the fetch backoff it keeps in Redis.
import { sql } from "drizzle-orm";
import type { Database } from "@gev/db";
import { readyRedis } from "@/lib/redis";
import type { MutateOutcome } from "@/features/admin/action";
import {
  approvedFields,
  learnedTrust,
  readPreview,
  type ChannelFields,
  type ChannelFilter,
} from "./channels";
import type { CandidateStatus, ChannelStatus, OsintCamp, OsintCategory } from "./types";

export interface AdminChannel {
  id: string;
  handle: string;
  title: string | null;
  category: OsintCategory;
  camp: OsintCamp;
  bloc: string;
  language: string;
  homeIso: string | null;
  verified: boolean;
  status: ChannelStatus;
  statusReason: string | null;
  trustPrior: number;
  trust: number;
  confirmedCount: number;
  contradictedCount: number;
  filter: ChannelFilter | null;
  postsPerDay: number;
  lastFetchAt: number | null;
  consecutiveFailures: number;
  addedBy: string | null;
  createdAt: number;
}

export interface AdminCandidate {
  id: string;
  handle: string;
  forwardCount: number;
  forwardedBy: Record<string, number>;
  assessment: Record<string, unknown> | null;
  status: CandidateStatus;
  firstSeenAt: number;
  lastSeenAt: number;
  decidedAt: number | null;
}

const CHANNEL = sql`
  id::text as id, handle, title, category::text as category, camp::text as camp, bloc, language,
  trim(home_iso) as "homeIso", verified, status::text as status, status_reason as "statusReason",
  trust_prior::float8 as "trustPrior", trust::float8 as trust, confirmed_count as "confirmedCount",
  contradicted_count as "contradictedCount", filter, posts_per_day::float8 as "postsPerDay",
  extract(epoch from last_fetch_at)::float8 as "lastFetchAt", consecutive_failures as "consecutiveFailures",
  added_by as "addedBy", extract(epoch from created_at)::float8 as "createdAt"`;

/** Every channel, the troubled ones first. */
export async function listChannels(db: Database): Promise<AdminChannel[]> {
  return (
    await db.execute(sql`select ${CHANNEL} from osint_channels
      order by (status = 'paused' and status_reason = 'fetch_failures') desc, status, category, lower(handle)`)
  ).rows as unknown as AdminChannel[];
}

export async function listCandidates(
  db: Database,
  status: CandidateStatus,
): Promise<AdminCandidate[]> {
  return (
    await db.execute(sql`
      select id::text as id, handle, forward_count as "forwardCount", forwarded_by as "forwardedBy", assessment,
             status::text as status, extract(epoch from first_seen_at)::float8 as "firstSeenAt",
             extract(epoch from last_seen_at)::float8 as "lastSeenAt", extract(epoch from decided_at)::float8 as "decidedAt"
      from osint_candidates where status = ${status}::osint_candidate_status
      order by forward_count desc, id desc limit 200`)
  ).rows as unknown as AdminCandidate[];
}

/** Fetch a channel's public preview once (AC-21: only after the handle is checked). */
export async function previewOf(
  handle: string,
): Promise<{ posts: number; title: string | null; verified: boolean } | null> {
  try {
    const r = await fetch(`https://t.me/s/${handle}`, {
      signal: AbortSignal.timeout(10_000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; GodsEyeView/1.0)" },
      redirect: "manual",
      cache: "no-store",
    });
    return r.status === 200 ? readPreview(await r.text()) : null;
  } catch {
    return null;
  }
}

const fieldsJson = (f: ChannelFilter | null | undefined) =>
  f === undefined ? undefined : f === null ? null : JSON.stringify(f);

/** Add a channel (POST): unique handle, a live preview with posts. */
export async function addChannel(
  db: Database,
  input: ChannelFields & { handle: string },
  adminId: string,
): Promise<MutateOutcome<AdminChannel>> {
  const taken = await db.execute(
    sql`select 1 from osint_channels where lower(handle) = lower(${input.handle})`,
  );
  if (taken.rows.length) return { ok: false, status: 409, error: "this channel is already listed" };
  const preview = await previewOf(input.handle);
  if (!preview) return { ok: false, status: 422, error: "the channel preview is unreachable" };
  if (preview.posts === 0)
    return { ok: false, status: 422, error: "the channel preview has no posts" };
  const [row] = (
    await db.execute(sql`
      insert into osint_channels (handle, title, category, camp, bloc, language, home_iso, verified, trust_prior, trust, filter, added_by)
      values (${input.handle}, ${preview.title}, ${input.category}::osint_category, ${input.camp}::osint_camp, ${input.bloc},
              ${input.language}, ${input.homeIso}, ${preview.verified}, ${input.trustPrior}, ${input.trustPrior},
              ${fieldsJson(input.filter)}::jsonb, ${adminId})
      on conflict ((lower(handle))) do nothing
      returning ${CHANNEL}`)
  ).rows as unknown as AdminChannel[];
  if (!row) return { ok: false, status: 409, error: "this channel is already listed" };
  return { ok: true, result: row, detail: { ...input, id: row.id } };
}

/** Change a channel (PATCH). The learned trust follows a new prior; a resume clears the
 * failures, the reason and the engine's backoff (AC-2). */
export async function updateChannel(
  db: Database,
  id: string,
  patch: Partial<ChannelFields> & { status?: ChannelStatus },
): Promise<MutateOutcome<AdminChannel>> {
  const [row] = (
    await db.execute(sql`
      update osint_channels set
        category = coalesce(${patch.category ?? null}::osint_category, category),
        camp = coalesce(${patch.camp ?? null}::osint_camp, camp),
        bloc = coalesce(${patch.bloc ?? null}, bloc),
        language = coalesce(${patch.language ?? null}, language),
        home_iso = case when ${patch.homeIso !== undefined}::boolean then ${patch.homeIso ?? null} else home_iso end,
        filter = case when ${patch.filter !== undefined}::boolean then ${fieldsJson(patch.filter) ?? null}::jsonb else filter end,
        trust_prior = coalesce(${patch.trustPrior ?? null}::real, trust_prior),
        trust = (coalesce(${patch.trustPrior ?? null}::real, trust_prior) * 10 + confirmed_count) / (10 + confirmed_count + contradicted_count),
        status = coalesce(${patch.status ?? null}::osint_channel_status, status),
        status_reason = case when ${patch.status ?? null}::text is null then status_reason
                             when ${patch.status ?? null}::text = 'active' then null else 'admin' end,
        consecutive_failures = case when ${patch.status ?? null}::text = 'active' then 0 else consecutive_failures end,
        updated_at = now()
      where id = ${id}::bigint
      returning ${CHANNEL}`)
  ).rows as unknown as AdminChannel[];
  if (!row) return { ok: false, status: 404, error: "unknown channel" };
  if (patch.status === "active") {
    const redis = await readyRedis();
    await redis?.del(`osint:backoff:${row.id}`).catch(() => 0);
  }
  return { ok: true, result: row, detail: { id: row.id, handle: row.handle, ...patch } };
}

/** Approve or reject a pending candidate (AC-17). Approving creates an active channel
 * from the assessment and the admin's overrides, or reactivates a removed one. */
export async function decideCandidate(
  db: Database,
  id: string,
  decision: "approve" | "reject",
  overrides: Partial<ChannelFields>,
  adminId: string,
): Promise<MutateOutcome<{ candidate: AdminCandidate; channel: AdminChannel | null }>> {
  return db.transaction(async (tx) => {
    const [c] = (
      await tx.execute(sql`
        select id::text as id, handle, status::text as status, assessment from osint_candidates
        where id = ${id}::bigint for update`)
    ).rows as unknown as {
      id: string;
      handle: string;
      status: CandidateStatus;
      assessment: Record<string, unknown> | null;
    }[];
    if (!c) return { ok: false, status: 404, error: "unknown candidate" };
    if (c.status !== "pending") return { ok: false, status: 409, error: "already decided" };
    let channel: AdminChannel | null = null;
    if (decision === "approve") {
      const fields = approvedFields(c.assessment, overrides);
      if (!fields.ok) return { ok: false, status: 422, error: fields.error };
      const f = fields.value;
      const [existing] = (
        await tx.execute(
          sql`select id::text as id, status::text as status from osint_channels where lower(handle) = lower(${c.handle}) for update`,
        )
      ).rows as unknown as { id: string; status: ChannelStatus }[];
      if (existing && existing.status !== "removed")
        return { ok: false, status: 409, error: "this channel is already listed" };
      const title = typeof c.assessment?.title === "string" ? c.assessment.title : null;
      const verified = c.assessment?.verified === true;
      const rows = existing
        ? await tx.execute(sql`
            update osint_channels set category = ${f.category}::osint_category, camp = ${f.camp}::osint_camp, bloc = ${f.bloc},
              language = ${f.language}, home_iso = ${f.homeIso}, trust_prior = ${f.trustPrior},
              trust = (${f.trustPrior}::real * 10 + confirmed_count) / (10 + confirmed_count + contradicted_count),
              filter = ${fieldsJson(f.filter) ?? null}::jsonb, status = 'active', status_reason = null, consecutive_failures = 0, updated_at = now()
            where id = ${existing.id}::bigint returning ${CHANNEL}`)
        : await tx.execute(sql`
            insert into osint_channels (handle, title, category, camp, bloc, language, home_iso, verified, trust_prior, trust, filter, added_by)
            values (${c.handle}, ${title}, ${f.category}::osint_category, ${f.camp}::osint_camp, ${f.bloc}, ${f.language}, ${f.homeIso},
                    ${verified}, ${f.trustPrior}, ${learnedTrust(f.trustPrior, 0, 0)}, ${fieldsJson(f.filter) ?? null}::jsonb, ${adminId})
            returning ${CHANNEL}`);
      channel = (rows.rows as unknown as AdminChannel[])[0] ?? null;
    }
    const [candidate] = (
      await tx.execute(sql`
        update osint_candidates set status = ${decision === "approve" ? "approved" : "rejected"}::osint_candidate_status,
          decided_by = ${adminId}, decided_at = now()
        where id = ${id}::bigint
        returning id::text as id, handle, forward_count as "forwardCount", forwarded_by as "forwardedBy", assessment,
                  status::text as status, extract(epoch from first_seen_at)::float8 as "firstSeenAt",
                  extract(epoch from last_seen_at)::float8 as "lastSeenAt", extract(epoch from decided_at)::float8 as "decidedAt"`)
    ).rows as unknown as AdminCandidate[];
    return {
      ok: true,
      result: { candidate: candidate!, channel },
      detail: { id, handle: c.handle, decision, channelId: channel?.id ?? null, overrides },
    };
  });
}
