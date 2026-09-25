// The common admin-mutation envelope (spec 0015 AC-1, AC-9, AC-11): gate on
// `is_admin`, require a reason, require an explicit confirm for money and
// destructive actions, run the mutation, then write the `moderation_actions`
// audit row — in that exact order, so a rejected gate, reason, or confirm
// never mutates anything, and a mutation failure never gets audited as if it
// succeeded. Every /api/admin/* write route is a thin wrapper around this.
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@gev/db";
import { requireAdmin } from "./auth";
import { checkConfirmation, requireReason } from "./authz";
import { writeAudit } from "./db";
import type { ModerationAction, ModerationTarget } from "./types";

export interface ActionPayload {
  reason?: string;
  confirm?: boolean;
  [key: string]: unknown;
}

export type MutateOutcome<T> =
  { ok: true; result: T; detail?: unknown } | { ok: false; status: number; error: string };

export interface AdminActionSpec {
  action: ModerationAction;
  targetType: ModerationTarget;
  targetId: string | null;
  detail?: unknown;
}

async function readJson(req: NextRequest): Promise<ActionPayload> {
  return (await req.json().catch(() => ({}))) as ActionPayload;
}

/** Runs one gated, audited admin mutation and shapes the HTTP response. The
 * optional `after` hook runs once the audit row exists, for a route that
 * needs the fresh `auditId` as the `resolution_action_id` on a report it just
 * resolved (spec 0013/0015: a report moves open → actioned linked to the
 * action that resolved it) — a failure there is logged, not surfaced, since
 * the primary action already succeeded and was already audited. */
export async function runAdminAction<T>(
  db: Database,
  req: NextRequest,
  spec: AdminActionSpec,
  mutate: (ctx: {
    adminId: string;
    reason: string;
    payload: ActionPayload;
  }) => Promise<MutateOutcome<T>>,
  after?: (ctx: { adminId: string; auditId: string; result: T }) => Promise<void>,
): Promise<NextResponse> {
  try {
    const gate = await requireAdmin(db, req);
    if (!gate.ok) {
      return NextResponse.json(
        { error: gate.status === 401 ? "sign in required" : "admin only" },
        { status: gate.status },
      );
    }

    const payload = await readJson(req);
    const reasonCheck = requireReason(payload.reason);
    if (!reasonCheck.ok)
      return NextResponse.json({ error: "a reason is required" }, { status: 422 });

    const confirmCheck = checkConfirmation(spec.action, payload.confirm);
    if (!confirmCheck.ok) {
      return NextResponse.json({ error: "this action requires confirm: true" }, { status: 422 });
    }

    const outcome = await mutate({ adminId: gate.user.id, reason: reasonCheck.reason, payload });
    if (!outcome.ok) return NextResponse.json({ error: outcome.error }, { status: outcome.status });

    const auditId = await writeAudit(db, {
      actorUserId: gate.user.id,
      targetType: spec.targetType,
      targetId: spec.targetId,
      action: spec.action,
      reason: reasonCheck.reason,
      detail: outcome.detail ?? spec.detail,
    });

    if (after) {
      await after({ adminId: gate.user.id, auditId, result: outcome.result }).catch(
        (err: unknown) => {
          console.error(`admin action ${spec.action}: post-audit follow-up failed`, err);
        },
      );
    }

    return NextResponse.json({ ok: true, auditId, result: outcome.result });
  } catch (err) {
    console.error(
      `admin action ${spec.action} on ${spec.targetType}:${spec.targetId ?? "-"} failed`,
      err,
    );
    return NextResponse.json({ error: "action failed" }, { status: 502 });
  }
}
