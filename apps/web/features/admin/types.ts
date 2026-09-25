// Admin console view types (spec 0015). The action/target/status unions are
// derived from the one Drizzle schema (`@gev/db`) rather than restated, so a
// schema migration that extends an enum cannot silently drift from the UI
// (DRY: one source of truth, AGENTS.md).
import { marketStatus, moderationAction, moderationTarget, reportStatus } from "@gev/db";

export type ModerationAction = (typeof moderationAction.enumValues)[number];
export type ModerationTarget = (typeof moderationTarget.enumValues)[number];
export type ReportStatus = (typeof reportStatus.enumValues)[number];
export type MarketStatus = (typeof marketStatus.enumValues)[number];

export interface AdminUser {
  id: string;
  walletPubkey: string;
  handle: string | null;
  isAdmin: boolean;
  isBanned: boolean;
}

export interface AdminMarketRow {
  id: string;
  question: string;
  category: string | null;
  status: MarketStatus;
  source: "ai" | "community";
  totalVolume: number; // display USD
  createdAt: string;
}

export interface ModerationActionRow {
  id: string;
  actorUserId: string;
  targetType: ModerationTarget;
  targetId: string | null;
  action: ModerationAction;
  reason: string | null;
  detail: unknown;
  createdAt: string;
}

export interface ChatReportRow {
  id: string;
  messageId: string;
  messageBody: string;
  reporterUserId: string;
  reason: string | null;
  status: ReportStatus;
  createdAt: string;
}

export interface MarketReportRow {
  id: string;
  marketId: string;
  marketQuestion: string;
  reporterUserId: string;
  reason: string | null;
  status: ReportStatus;
  createdAt: string;
}

export interface FlaggedResolutionRow {
  marketId: string;
  question: string;
  flagReason: string | null;
  observedAt: string | null;
}

export interface DraftMonitorRow {
  id: string;
  question: string;
  status: string;
  validationStatus: string;
  createdAt: string;
}

export type QueueKind =
  "chat-reports" | "market-reports" | "resolutions" | "drafts" | "disputes" | "escalations";

/** An open dispute for the admin's decision (spec 0017 AC-23). */
export interface DisputeQueueRow {
  marketDbId: string;
  marketId: string;
  question: string;
  outcomeLabels: string[];
  round: number;
  proposedOutcome: number;
  observedValue: string;
  /** e6 strings */
  bond: string;
  disputeBond: string;
  disputer: string;
  reason: string | null;
  disputedAt: number;
  /** 0, 24 or 48: the alarm the engine raised (AC-23). */
  alarmLevel: number;
  /** When the dispute voids by itself without a decision (AC-18). */
  expiresAt: number;
  evidenceCount: number;
  evidence: { title: string | null; url: string | null; excerpt: string | null; status: string }[];
  agentRun: {
    kind: string;
    verdict: string | null;
    reason: string | null;
    counts: unknown;
    prompt: string | null;
    response: string | null;
  } | null;
}

/** A market the agent could not settle alone (AC-19, AC-23): sources disagree, no
 * evidence at half the grace, a hint without corroboration, or the budget used up. */
export interface EscalationRow {
  marketDbId: string;
  marketId: string;
  question: string;
  outcomeLabels: string[];
  kind: string | null;
  resolveAt: number;
  reason: string | null;
  since: number;
}
