// Admin authorization rules (spec 0015 AC-1, AC-2, AC-9, AC-11): a single flat
// `is_admin` role, every action needs a reason, the last admin can never be
// demoted, and money/destructive actions need an explicit confirm step. Pure
// so the gate is unit tested without a database; the route re-checks
// `users.is_admin` server side regardless (never client gated).
import type { ModerationAction } from "./types";

export function isAdmin(user: { isAdmin: boolean } | null | undefined): boolean {
  return user?.isAdmin === true;
}

/** AC-2: an existing admin can demote another, but never the last one. */
export function canRevokeAdmin(remainingAdminCount: number): boolean {
  return remainingAdminCount > 1;
}

export type ReasonCheck = { ok: true; reason: string } | { ok: false; error: "reason_required" };

/** AC-1, AC-9: every admin action requires a non-empty reason. */
export function requireReason(reason: string | null | undefined): ReasonCheck {
  const trimmed = (reason ?? "").trim();
  return trimmed.length > 0
    ? { ok: true, reason: trimmed }
    : { ok: false, error: "reason_required" };
}

/** AC-8, AC-9: the money actions — a mistake here moves real value (even on
 * devnet, the treasury and the mainnet-switch config), so they need an
 * explicit confirm on top of the reason every action already requires. */
export const MONEY_ACTIONS: ReadonlySet<ModerationAction> = new Set([
  "withdraw_treasury",
  "update_config",
  "rotate_oracle",
  // spec 0017: a decision moves bonds and settles the market; a proposal draws a bond
  "decide_dispute",
  "propose_outcome",
]);

/** AC-9: destructive or irreversible actions also require confirmation —
 * void is terminal, ban/revoke_admin remove access immediately. */
export const DESTRUCTIVE_ACTIONS: ReadonlySet<ModerationAction> = new Set([
  "void",
  "ban",
  "revoke_admin",
  "delete",
]);

export function requiresConfirmation(action: ModerationAction): boolean {
  return MONEY_ACTIONS.has(action) || DESTRUCTIVE_ACTIONS.has(action);
}

export type ConfirmCheck = { ok: true } | { ok: false; error: "confirmation_required" };

/** The client must pass `confirm: true` for a money/destructive action; a
 * missing or false confirm is rejected before anything mutates. */
export function checkConfirmation(
  action: ModerationAction,
  confirm: boolean | undefined,
): ConfirmCheck {
  if (!requiresConfirmation(action)) return { ok: true };
  return confirm === true ? { ok: true } : { ok: false, error: "confirmation_required" };
}
