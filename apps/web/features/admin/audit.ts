// The audit log filter (spec 0015 AC-12): every admin action is reviewable by
// actor, target, and action. Pure so the filter is unit tested directly.
import type { ModerationActionRow, ModerationAction, ModerationTarget } from "./types";

export interface AuditFilter {
  actorUserId?: string;
  targetType?: ModerationTarget;
  action?: ModerationAction;
}

export function filterAuditLog(
  rows: readonly ModerationActionRow[],
  filter: AuditFilter,
): ModerationActionRow[] {
  return rows.filter((r) => {
    if (filter.actorUserId && r.actorUserId !== filter.actorUserId) return false;
    if (filter.targetType && r.targetType !== filter.targetType) return false;
    if (filter.action && r.action !== filter.action) return false;
    return true;
  });
}
