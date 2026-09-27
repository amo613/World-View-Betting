// GET /api/markets/[id]/resolution: how a market resolves (spec 0017 AC-2, AC-22):
// its rules, the latest proposal with its challenge window, the dispute and its
// decision, and the evidence rows (newest first). The mirror is written by the
// engine's agent and indexer and by the execute route; this only reads it.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import type { ResolutionDto } from "@/features/resolution/dto";
import { edgeCasesOf } from "@/features/resolution/types";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const EVIDENCE_LIMIT = 60;

interface Row {
  market: {
    kind: string | null;
    mode: "direct" | "optimistic";
    rules_text: string | null;
    deadline_kind: ResolutionDto["deadlineKind"];
    cancel_rule: ResolutionDto["cancelRule"];
    void_reason: string | null;
    event: { title: string; starts_at: number | string; status: string } | null;
    edge_cases: unknown;
  } | null;
  proposal: {
    id: string;
    round: number;
    outcome: number;
    observed_value: string;
    bond: string;
    proposed_at: number;
    challenge_ends_at: number;
    is_early: boolean;
    status: NonNullable<ResolutionDto["proposal"]>["status"];
  } | null;
  dispute: {
    disputer: string;
    bond: string;
    reason: string | null;
    disputed_at: number;
    decision: NonNullable<ResolutionDto["dispute"]>["decision"];
    decided_outcome: number | null;
    payout_disputer: string | null;
    payout_proposer: string | null;
    protocol_cut: string | null;
    alarm_level: number;
  } | null;
  evidence: {
    id: string;
    title: string | null;
    url: string | null;
    host: string | null;
    event_at: number | null;
    excerpt: string | null;
    review_status: ResolutionDto["evidence"][number]["reviewStatus"];
    origin: ResolutionDto["evidence"][number]["origin"];
    note: string | null;
  }[];
  evidence_count: number;
  ai: {
    prior_bps: number | null;
    model: string | null;
    prompt_version: string | null;
    rules: { model: string | null; prompt_version: string | null } | null;
    approval: {
      verdict: string | null;
      model: string | null;
      prompt_version: string | null;
      at: number | null;
    } | null;
    decision: {
      kind: string | null;
      verdict: string | null;
      model: string | null;
      prompt_version: string | null;
      at: number | null;
    } | null;
    kind_record: { prior: number; won: number }[] | null;
  } | null;
}

export const GET = protect(
  "public_read",
  async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    let row: Row | undefined;
    try {
      row = (
        await getDb().execute(sql`
        with m as (select id, kind, resolution_mode, rules_text, deadline_kind, cancel_rule, scheduled_event_id, edge_cases from markets where market_id = ${id}::numeric),
        p as (
          select p.* from market_proposals p join m on m.id = p.market_id order by p.round desc limit 1
        )
        select
          (select json_build_object('kind', m.kind::text, 'mode', m.resolution_mode::text, 'rules_text', m.rules_text,
                  'deadline_kind', m.deadline_kind::text, 'cancel_rule', m.cancel_rule::text, 'edge_cases', m.edge_cases,
                  'void_reason', (select r.void_reason::text from resolutions r where r.market_id = m.id),
                  'event', (select json_build_object('title', e.title, 'starts_at', extract(epoch from e.starts_at)::bigint, 'status', e.status::text)
                            from scheduled_events e where e.id = m.scheduled_event_id)) from m) as market,
          (select json_build_object('id', p.id::text, 'round', p.round, 'outcome', p.outcome_index, 'observed_value', p.observed_value::text,
                  'bond', p.bond_amount::text, 'proposed_at', extract(epoch from p.proposed_at)::bigint,
                  'challenge_ends_at', extract(epoch from p.challenge_ends_at)::bigint, 'is_early', p.is_early, 'status', p.status::text) from p) as proposal,
          (select json_build_object('disputer', d.disputer_pubkey, 'bond', d.bond_amount::text, 'reason', d.reason,
                  'disputed_at', extract(epoch from d.disputed_at)::bigint, 'decision', d.decision::text, 'decided_outcome', d.decided_outcome_index,
                  'payout_disputer', d.payout_disputer::text, 'payout_proposer', d.payout_proposer::text, 'protocol_cut', d.protocol_cut::text,
                  'alarm_level', d.alarm_level)
             from market_disputes d join p on p.id = d.proposal_id) as dispute,
          coalesce((select json_agg(e order by e.sort_at desc) from (
             select e.id::text as id, e.title, e.url, coalesce(e.registrable_domain, substring(e.url from '^https?://([^/]+)')) as host,
                    extract(epoch from e.event_at)::bigint as event_at, e.excerpt, e.review_status::text as review_status,
                    e.origin::text as origin, e.review_note as note, coalesce(e.event_at, e.created_at) as sort_at
             from evidence e join m on m.id = e.market_id
             order by coalesce(e.event_at, e.created_at) desc limit ${EVIDENCE_LIMIT}) e), '[]'::json) as evidence,
          (select count(*)::int from evidence e join m on m.id = e.market_id) as evidence_count,
          (select json_build_object(
              'prior_bps', d.ai_prior_bps, 'model', coalesce(d.model_version, d.gen_model), 'prompt_version', d.prompt_version,
              'rules', (select json_build_object('model', a.model, 'prompt_version', a.prompt_version)
                        from agent_runs a where a.draft_id = d.id and a.kind = 'write_rules' order by a.id desc limit 1),
              'approval', (select json_build_object('verdict', a.verdict::text, 'model', a.model, 'prompt_version', a.prompt_version,
                                                    'at', extract(epoch from a.finished_at)::bigint)
                           from agent_runs a where a.draft_id = d.id and a.kind = 'approve' order by a.id desc limit 1),
              'decision', (select json_build_object('kind', a.kind::text, 'verdict', a.verdict::text, 'model', a.model,
                                                    'prompt_version', a.prompt_version, 'at', extract(epoch from a.finished_at)::bigint)
                           from agent_runs a join m on a.market_id = m.id
                           where a.kind in ('propose', 'early_check', 'recheck') and a.model is not null order by a.id desc limit 1),
              'kind_record', (select json_agg(json_build_object('prior', d2.ai_prior_bps, 'won', r.winning_outcome_index))
                              from markets m2
                              join market_drafts d2 on d2.id = (m2.market_id - 4503599627370496)::bigint
                              join resolutions r on r.market_id = m2.id
                              where m2.kind is not distinct from (select kind from m) and d2.ai_prior_bps is not null
                                and r.winning_outcome_index is not null and jsonb_array_length(d2.proposed_outcomes) = 2))
             from market_drafts d
             where d.id = (select (mm.market_id - 4503599627370496)::bigint from markets mm where mm.market_id = ${id}::numeric)
               and (d.ai_prior_bps is not null or d.published_by::text = 'system' or d.kind::text = 'free_form')) as ai`)
      ).rows[0] as Row | undefined;
    } catch (err) {
      console.error("markets/resolution: read failed", err);
      return NextResponse.json({ error: "resolution unavailable" }, { status: 503 });
    }
    if (!row?.market) return NextResponse.json({ error: "market not found" }, { status: 404 });
    const m = row.market;
    const p = row.proposal;
    const d = row.dispute;
    const body: ResolutionDto = {
      kind: m.kind,
      mode: m.mode,
      rulesText: m.rules_text,
      deadlineKind: m.deadline_kind,
      cancelRule: m.cancel_rule,
      voidReason: m.void_reason,
      event: m.event
        ? { title: m.event.title, startsAt: Number(m.event.starts_at), status: m.event.status }
        : null,
      edgeCases: edgeCasesOf(m.edge_cases),
      ai: row.ai
        ? {
            priorBps: row.ai.prior_bps,
            model: row.ai.model,
            promptVersion: row.ai.prompt_version,
            rules: row.ai.rules
              ? { model: row.ai.rules.model, promptVersion: row.ai.rules.prompt_version }
              : null,
            approval: row.ai.approval
              ? {
                  model: row.ai.approval.model,
                  promptVersion: row.ai.approval.prompt_version,
                  verdict: row.ai.approval.verdict,
                  at: row.ai.approval.at === null ? null : Number(row.ai.approval.at),
                }
              : null,
            decision: row.ai.decision
              ? {
                  model: row.ai.decision.model,
                  promptVersion: row.ai.decision.prompt_version,
                  verdict: row.ai.decision.verdict,
                  kind: row.ai.decision.kind,
                  at: row.ai.decision.at === null ? null : Number(row.ai.decision.at),
                }
              : null,
            kindRecord: row.ai.kind_record ?? [],
          }
        : null,
      proposal: p
        ? {
            round: p.round,
            outcome: p.outcome,
            observedValue: p.observed_value,
            bond: p.bond ?? "0",
            proposedAt: Number(p.proposed_at),
            challengeEndsAt: Number(p.challenge_ends_at),
            isEarly: p.is_early,
            status: p.status,
          }
        : null,
      dispute: d
        ? {
            disputer: d.disputer,
            bond: d.bond ?? "0",
            reason: d.reason,
            disputedAt: Number(d.disputed_at),
            decision: d.decision,
            decidedOutcome: d.decided_outcome,
            payoutDisputer: d.payout_disputer,
            payoutProposer: d.payout_proposer,
            protocolCut: d.protocol_cut,
            alarmLevel: d.alarm_level,
          }
        : null,
      evidence: row.evidence.map((e) => ({
        id: e.id,
        title: e.title,
        url: e.url && /^https?:\/\//.test(e.url) ? e.url : null,
        host: e.host,
        eventAt: e.event_at === null ? null : Number(e.event_at),
        excerpt: e.excerpt,
        reviewStatus: e.review_status,
        origin: e.origin,
        note: e.note,
      })),
      evidenceCount: row.evidence_count,
    };
    return NextResponse.json(body);
  },
);
