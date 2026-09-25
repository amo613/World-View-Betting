// Seeded sample admin data so the console renders before the database is
// wired (mirrors `features/trade/sample.ts`). API routes fall back to this on
// a database error and mark the response `source: "sample"`, never silently.
import type {
  AdminMarketRow,
  ChatReportRow,
  DraftMonitorRow,
  FlaggedResolutionRow,
  MarketReportRow,
  ModerationActionRow,
} from "./types";

export function sampleMarkets(): AdminMarketRow[] {
  const now = new Date().toISOString();
  return [
    {
      id: "42",
      question: "Will the ceasefire hold past Friday?",
      category: "conflict",
      status: "open",
      source: "ai",
      totalVolume: 12_400,
      createdAt: now,
    },
    {
      id: "17",
      question: "M6+ quake in the Pacific ring within 24h?",
      category: "quakes",
      status: "suspended",
      source: "ai",
      totalVolume: 3_100,
      createdAt: now,
    },
    {
      id: "8",
      question: "Brent crude closes above $90 this week?",
      category: "commodity",
      source: "community",
      status: "open",
      totalVolume: 890,
      createdAt: now,
    },
  ];
}

export function sampleAuditLog(): ModerationActionRow[] {
  const now = new Date().toISOString();
  return [
    {
      id: "1",
      actorUserId: "admin1",
      targetType: "market",
      targetId: "17",
      action: "suspend",
      reason: "Unverified feed spike",
      detail: null,
      createdAt: now,
    },
    {
      id: "2",
      actorUserId: "admin1",
      targetType: "message",
      targetId: "3",
      action: "delete",
      reason: "Spam",
      detail: null,
      createdAt: now,
    },
  ];
}

export function sampleChatReports(): ChatReportRow[] {
  const now = new Date().toISOString();
  return [
    {
      id: "1",
      messageId: "3",
      messageBody: "[reported message]",
      reporterUserId: "u2",
      reason: "spam",
      status: "open",
      createdAt: now,
    },
  ];
}

export function sampleMarketReports(): MarketReportRow[] {
  const now = new Date().toISOString();
  return [
    {
      id: "1",
      marketId: "17",
      marketQuestion: "M6+ quake in the Pacific ring within 24h?",
      reporterUserId: "u4",
      reason: "Feed looks stale",
      status: "open",
      createdAt: now,
    },
  ];
}

export function sampleFlaggedResolutions(): FlaggedResolutionRow[] {
  return [
    {
      marketId: "9",
      question: "Will EIA report a draw this week?",
      flagReason: "ambiguous_resolution",
      observedAt: new Date().toISOString(),
    },
  ];
}

export function sampleDrafts(): DraftMonitorRow[] {
  const now = new Date().toISOString();
  return [
    {
      id: "101",
      question: "Will NASA FIRMS log 100+ fires in the region today?",
      status: "published",
      validationStatus: "valid",
      createdAt: now,
    },
  ];
}
