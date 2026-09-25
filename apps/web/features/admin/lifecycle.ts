// Market lifecycle rules the admin console drives (spec 0015 AC-3, AC-5).
// Suspend/unsuspend are reversible; void is terminal. There is deliberately no
// admin "close" of a live market — closing would strand funds, so a bad
// market is voided (refunded) instead, per the spec's key invariants. Pure so
// every transition is unit tested against the exact enum values in the schema.
import type { MarketStatus } from "./types";

const TERMINAL: ReadonlySet<MarketStatus> = new Set(["resolved", "voided"]);

/** AC-3: only an open market can be suspended. */
export function canSuspend(status: MarketStatus): boolean {
  return status === "open";
}

/** AC-3: only a suspended market can be unsuspended (reversible). */
export function canUnsuspend(status: MarketStatus): boolean {
  return status === "suspended";
}

/** AC-3: void is available from any non-terminal state; it is the terminal
 * admin action (never "close" — void always refunds via spec 0007). */
export function canVoid(status: MarketStatus): boolean {
  return !TERMINAL.has(status);
}

/** AC-5: a market report is accepted only on a non-terminal, non-closed
 * market — once trading is over there is no admin action left to take. */
const REPORT_BLOCKED: ReadonlySet<MarketStatus> = new Set(["resolved", "voided", "closed"]);

export function canReportMarket(status: MarketStatus): boolean {
  return !REPORT_BLOCKED.has(status);
}
