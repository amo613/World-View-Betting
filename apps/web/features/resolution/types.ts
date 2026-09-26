// How a market resolves, as the market panel and the portfolio show it (spec 0017
// AC-22): the rules, the live proposal with its challenge countdown, a dispute and
// its decision, and the evidence the proposal rests on. Pure, no I/O.
import { DISPUTE_MIN_STAKE, MARKET_STATUS } from "@gev/domain/program";
import type { AiView } from "./ai";

export interface ProposalView {
  round: number;
  outcome: number;
  observedValue: string;
  /** e6 */
  bond: bigint;
  proposedAt: number;
  challengeEndsAt: number;
  isEarly: boolean;
  status: "in_challenge" | "disputed" | "finalized" | "overturned" | "rejected" | "voided";
}

export interface DisputeView {
  disputer: string;
  bond: bigint;
  reason: string | null;
  disputedAt: number;
  decision: "upheld" | "overturned" | "rejected" | "voided" | "timed_out" | null;
  decidedOutcome: number | null;
  payoutDisputer: bigint | null;
  payoutProposer: bigint | null;
  protocolCut: bigint | null;
  alarmLevel: number;
}

export interface EvidenceView {
  id: string;
  title: string | null;
  url: string | null;
  host: string | null;
  eventAt: number | null;
  excerpt: string | null;
  reviewStatus: "pending" | "checked" | "rejected" | "used";
  origin: "agent" | "feed" | "user_hint" | "admin";
  note: string | null;
}

/** What the market does in one edge case (spec 0019 AC-2). */
export type EdgeAction = "resolve_no" | "void" | "next_value" | "wait" | "admin" | "not_applicable";

export interface EdgeCase {
  key: string;
  /** "If a person dies" */
  label: string;
  action: EdgeAction;
  /** "Resolves No" */
  outcome: string;
  note: string;
}

const EDGE_CASES: [string, string][] = [
  ["death", "If a person dies"],
  ["postponement", "If the event is postponed"],
  ["source_outage", "If the source goes down"],
  ["revision", "If the figure is revised"],
  ["ambiguity", "If the result is unclear"],
];

const EDGE_OUTCOMES: Record<EdgeAction, string> = {
  resolve_no: "Resolves No",
  void: "Voided, refunded",
  next_value: "The next reading counts",
  wait: "Waits for the source",
  admin: "The admin decides",
  not_applicable: "Does not apply",
};

/** The five edge cases in a fixed order, from the market's `edge_cases` column;
 * a missing or malformed case is left out. */
export function edgeCasesOf(raw: unknown): EdgeCase[] {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, { action?: unknown; note?: unknown } | undefined>;
  return EDGE_CASES.flatMap(([key, label]) => {
    const c = obj[key];
    const action = c?.action as EdgeAction | undefined;
    if (!action || !(action in EDGE_OUTCOMES) || typeof c?.note !== "string") return [];
    return [{ key, label, action, outcome: EDGE_OUTCOMES[action], note: c.note }];
  });
}

export interface ResolutionView {
  kind: string | null;
  mode: "direct" | "optimistic";
  rulesText: string | null;
  deadlineKind: "by_date" | "scheduled_event" | null;
  cancelRule: "resolve_no" | "void" | null;
  voidReason: string | null;
  /** The scheduled event a scheduled_event market rides on (AC-3). */
  event: { title: string; startsAt: number; status: string } | null;
  /** What happens in the edge cases (spec 0019 AC-2). */
  edgeCases: EdgeCase[];
  /** The AI track record of an AI drafted market (spec 0019 AC-14). */
  ai: AiView | null;
  proposal: ProposalView | null;
  dispute: DisputeView | null;
  evidence: EvidenceView[];
  evidenceCount: number;
}

export type Phase =
  | { key: "open" }
  | { key: "halted" }
  | { key: "closed" }
  | { key: "proposed"; outcome: number; endsIn: number; isEarly: boolean }
  | { key: "disputed"; outcome: number; since: number }
  | { key: "final"; outcome: number }
  | { key: "voided"; reason: string | null };

/** The status chip of a market (AC-22): the chain status plus the live proposal. */
export function phaseOf(
  status: number,
  winningOutcome: number | undefined,
  r: Pick<ResolutionView, "proposal" | "dispute" | "voidReason"> | null,
  nowS: number,
): Phase {
  if (status === MARKET_STATUS.RESOLVED) return { key: "final", outcome: winningOutcome ?? 0 };
  if (status === MARKET_STATUS.VOID) return { key: "voided", reason: r?.voidReason ?? null };
  const p = r?.proposal;
  if (p?.status === "disputed")
    return { key: "disputed", outcome: p.outcome, since: r?.dispute?.disputedAt ?? p.proposedAt };
  if (p?.status === "in_challenge")
    return {
      key: "proposed",
      outcome: p.outcome,
      endsIn: Math.max(0, p.challengeEndsAt - nowS),
      isEarly: p.isEarly,
    };
  if (status === MARKET_STATUS.SUSPENDED) return { key: "halted" };
  if (status === MARKET_STATUS.CLOSED) return { key: "closed" };
  return { key: "open" };
}

/** Whether this wallet may dispute (AC-14): a proposal in its challenge window and
 * at least 1 tUSDC of remaining cost basis in the market. The program checks the
 * same on chain; the button only appears when it would pass. */
export function canDispute(p: ProposalView | null, costBasis: bigint, nowS: number): boolean {
  return (
    p !== null &&
    p.status === "in_challenge" &&
    nowS < p.challengeEndsAt &&
    costBasis >= DISPUTE_MIN_STAKE
  );
}

/** "1 h 05 min", "4 min 10 s": a challenge countdown. */
export function countdown(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  if (h > 0) return `${h} h ${String(m).padStart(2, "0")} min`;
  return `${m} min ${String(s % 60).padStart(2, "0")} s`;
}

// The stored labels (resolutions.void_reason, the refund_reason enum).
const VOID_LABELS: Record<string, string> = {
  void_non_resolvable: "the result could not be determined in time",
  ambiguous_resolution: "the data did not decide an outcome",
  admin_void: "the admin voided it",
  timeout_void: "it timed out",
  feed_gap: "its data source had a gap",
  event_cancelled: "the event was cancelled",
  dispute_timeout: "a dispute was not decided in time",
};

/** Why a market was voided, in words (refunds follow spec 0018 AC-8). */
export const voidLabel = (reason: string | null): string =>
  (reason && VOID_LABELS[reason]) || "it was voided";

/** What happened to the bonds after a decision (AC-17), from the disputer's side. */
export function decisionLine(d: DisputeView): string | null {
  switch (d.decision) {
    case "upheld":
      return "The admin upheld the proposal. The disputer's bond went half to the proposer and half to the reserve.";
    case "overturned":
      return `The admin overturned the proposal. The disputer got the bond back plus half of the proposer's.`;
    case "rejected":
      return "The admin found the proposal premature. The disputer got the bond back plus half of the proposer's; a new proposal follows.";
    case "voided":
      return "The admin voided the market. Both bonds were returned and positions are refunded.";
    case "timed_out":
      return "No decision came in time: the market voided, both bonds were returned and positions are refunded.";
    default:
      return null;
  }
}

/** One step of how a market resolves, as the popup's step bar shows it. */
export interface Step {
  label: string;
  note: string;
}

/** The steps a market walks and the one it is on (`active`); `tone` marks a
 * disputed or voided market. Data markets: trading, the reading, payout.
 * Optimistic ones add the proposal and its challenge window. */
export function stepsOf(
  mode: "direct" | "optimistic",
  phase: Phase,
  times: { tradingClosesAt: number; resolveAt: number },
  clock: (ts: number) => string,
): { steps: Step[]; active: number; tone: "normal" | "alert" | "void" } {
  const trading = { label: "Trading", note: `until ${clock(times.tradingClosesAt)}` };
  const tone = phase.key === "disputed" ? "alert" : phase.key === "voided" ? "void" : "normal";
  if (mode === "direct") {
    const steps = [
      trading,
      { label: "Reading", note: `the data at ${clock(times.resolveAt)}` },
      { label: "Paid out", note: "winners claim at once" },
    ];
    const active =
      phase.key === "final" || phase.key === "voided" ? 2 : phase.key === "open" ? 0 : 1;
    return { steps, active, tone };
  }
  const steps = [
    trading,
    { label: "Deadline", note: clock(times.resolveAt) },
    { label: "Proposal", note: "proposed with evidence" },
    { label: "Challenge", note: "holders may dispute" },
    { label: "Final", note: "winners claim" },
  ];
  const active =
    phase.key === "open"
      ? 0
      : phase.key === "halted" || phase.key === "closed"
        ? 2
        : phase.key === "proposed" || phase.key === "disputed"
          ? 3
          : 4;
  return { steps, active, tone };
}
