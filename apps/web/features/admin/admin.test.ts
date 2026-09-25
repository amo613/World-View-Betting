import { describe, expect, it } from "vitest";
import { filterAuditLog } from "./audit";
import {
  checkConfirmation,
  canRevokeAdmin,
  isAdmin,
  requireReason,
  requiresConfirmation,
} from "./authz";
import { canReportMarket, canSuspend, canUnsuspend, canVoid } from "./lifecycle";
import { filterByStatus, filterMarkets, paginateByCursor } from "./queue";
import type { AdminMarketRow, ModerationActionRow } from "./types";

describe("admin gate (AC-1, AC-11)", () => {
  it("only a flagged admin passes the gate", () => {
    expect(isAdmin({ isAdmin: true })).toBe(true);
    expect(isAdmin({ isAdmin: false })).toBe(false);
    expect(isAdmin(null)).toBe(false);
    expect(isAdmin(undefined)).toBe(false);
  });
});

describe("admin promotion guard (AC-2)", () => {
  it("refuses to demote the last admin", () => {
    expect(canRevokeAdmin(1)).toBe(false);
    expect(canRevokeAdmin(2)).toBe(true);
  });
});

describe("reason and confirmation (AC-1, AC-9)", () => {
  it("requires a non-empty reason", () => {
    expect(requireReason("  ")).toEqual({ ok: false, error: "reason_required" });
    expect(requireReason(null)).toEqual({ ok: false, error: "reason_required" });
    expect(requireReason(" bad market ")).toEqual({ ok: true, reason: "bad market" });
  });

  it("flags money and destructive actions as needing confirmation", () => {
    expect(requiresConfirmation("withdraw_treasury")).toBe(true);
    expect(requiresConfirmation("update_config")).toBe(true);
    expect(requiresConfirmation("rotate_oracle")).toBe(true);
    expect(requiresConfirmation("void")).toBe(true);
    expect(requiresConfirmation("ban")).toBe(true);
    expect(requiresConfirmation("suspend")).toBe(false);
  });

  it("rejects a money action without an explicit confirm", () => {
    expect(checkConfirmation("withdraw_treasury", undefined)).toEqual({
      ok: false,
      error: "confirmation_required",
    });
    expect(checkConfirmation("withdraw_treasury", false)).toEqual({
      ok: false,
      error: "confirmation_required",
    });
    expect(checkConfirmation("withdraw_treasury", true)).toEqual({ ok: true });
  });

  it("does not require confirmation for a routine action", () => {
    expect(checkConfirmation("suspend", undefined)).toEqual({ ok: true });
  });
});

describe("market lifecycle (AC-3)", () => {
  it("suspend only from open, unsuspend only from suspended", () => {
    expect(canSuspend("open")).toBe(true);
    expect(canSuspend("suspended")).toBe(false);
    expect(canUnsuspend("suspended")).toBe(true);
    expect(canUnsuspend("open")).toBe(false);
  });

  it("void is available unless already terminal; there is no admin close", () => {
    expect(canVoid("open")).toBe(true);
    expect(canVoid("suspended")).toBe(true);
    expect(canVoid("resolved")).toBe(false);
    expect(canVoid("voided")).toBe(false);
  });
});

describe("market report eligibility (AC-5)", () => {
  it("blocks reports on a terminal or closed market", () => {
    expect(canReportMarket("open")).toBe(true);
    expect(canReportMarket("suspended")).toBe(true);
    expect(canReportMarket("closed")).toBe(false);
    expect(canReportMarket("resolved")).toBe(false);
    expect(canReportMarket("voided")).toBe(false);
  });
});

describe("market browser filters (AC-3)", () => {
  const markets: AdminMarketRow[] = [
    {
      id: "1",
      question: "Ceasefire holds?",
      category: "conflict",
      status: "open",
      source: "ai",
      totalVolume: 100,
      createdAt: "",
    },
    {
      id: "2",
      question: "Quake in the Pacific?",
      category: "quakes",
      status: "suspended",
      source: "ai",
      totalVolume: 200,
      createdAt: "",
    },
    {
      id: "3",
      question: "Community: crude above $90?",
      category: "commodity",
      status: "open",
      source: "community",
      totalVolume: 50,
      createdAt: "",
    },
  ];

  it("filters by status, source, and a text query", () => {
    expect(filterMarkets(markets, { status: "suspended" })).toHaveLength(1);
    expect(filterMarkets(markets, { source: "community" })).toHaveLength(1);
    expect(filterMarkets(markets, { q: "quake" }).map((m) => m.id)).toEqual(["2"]);
    expect(filterMarkets(markets, {})).toHaveLength(3);
  });
});

describe("report queue and pagination (AC-4)", () => {
  const reports = [
    { id: "1", status: "open" as const },
    { id: "2", status: "actioned" as const },
    { id: "3", status: "open" as const },
  ];

  it("filters by status", () => {
    expect(filterByStatus(reports, "open")).toHaveLength(2);
    expect(filterByStatus(reports)).toHaveLength(3);
  });

  it("paginates by cursor", () => {
    const first = paginateByCursor(reports, null, 2);
    expect(first.page.map((r) => r.id)).toEqual(["1", "2"]);
    expect(first.nextCursor).toBe("2");
    const second = paginateByCursor(reports, first.nextCursor, 2);
    expect(second.page.map((r) => r.id)).toEqual(["3"]);
    expect(second.nextCursor).toBeNull();
  });
});

describe("audit log filter (AC-12)", () => {
  const rows: ModerationActionRow[] = [
    {
      id: "1",
      actorUserId: "a1",
      targetType: "market",
      targetId: "17",
      action: "suspend",
      reason: "r",
      detail: null,
      createdAt: "",
    },
    {
      id: "2",
      actorUserId: "a2",
      targetType: "message",
      targetId: "3",
      action: "delete",
      reason: "r",
      detail: null,
      createdAt: "",
    },
    {
      id: "3",
      actorUserId: "a1",
      targetType: "user",
      targetId: "u9",
      action: "ban",
      reason: "r",
      detail: null,
      createdAt: "",
    },
  ];

  it("filters by actor, target type, and action", () => {
    expect(filterAuditLog(rows, { actorUserId: "a1" })).toHaveLength(2);
    expect(filterAuditLog(rows, { targetType: "message" })).toHaveLength(1);
    expect(filterAuditLog(rows, { action: "ban" }).map((r) => r.id)).toEqual(["3"]);
    expect(filterAuditLog(rows, {})).toHaveLength(3);
  });
});
