import { describe, expect, it } from "vitest";
import { MARKET_STATUS } from "@gev/domain/program";
import {
  canDispute,
  countdown,
  stepsOf,
  decisionLine,
  edgeCasesOf,
  phaseOf,
  voidLabel,
  type DisputeView,
  type ProposalView,
} from "./types";

const proposal = (over: Partial<ProposalView> = {}): ProposalView => ({
  round: 0,
  outcome: 0,
  observedValue: "16",
  bond: 10_000_000n,
  proposedAt: 1_000,
  challengeEndsAt: 8_200,
  isEarly: true,
  status: "in_challenge",
  ...over,
});

describe("resolution status (spec 0017 AC-22)", () => {
  it("follows the chain status, then the live proposal", () => {
    expect(phaseOf(MARKET_STATUS.OPEN, undefined, null, 0)).toEqual({ key: "open" });
    expect(phaseOf(MARKET_STATUS.SUSPENDED, undefined, null, 0)).toEqual({ key: "halted" });
    expect(phaseOf(MARKET_STATUS.CLOSED, undefined, null, 0)).toEqual({ key: "closed" });
    const r = { proposal: proposal(), dispute: null, voidReason: null };
    expect(phaseOf(MARKET_STATUS.SUSPENDED, undefined, r, 2_000)).toEqual({
      key: "proposed",
      outcome: 0,
      endsIn: 6_200,
      isEarly: true,
    });
    const disputed = {
      proposal: proposal({ status: "disputed" }),
      dispute: { disputedAt: 3_000 } as DisputeView,
      voidReason: null,
    };
    expect(phaseOf(MARKET_STATUS.SUSPENDED, undefined, disputed, 4_000)).toEqual({
      key: "disputed",
      outcome: 0,
      since: 3_000,
    });
    expect(phaseOf(MARKET_STATUS.RESOLVED, 1, r, 9_000)).toEqual({ key: "final", outcome: 1 });
    expect(
      phaseOf(MARKET_STATUS.VOID, undefined, { ...r, voidReason: "dispute_timeout" }, 9_000),
    ).toEqual({
      key: "voided",
      reason: "dispute_timeout",
    });
    // A settled proposal no longer counts down.
    const done = { proposal: proposal({ status: "rejected" }), dispute: null, voidReason: null };
    expect(phaseOf(MARKET_STATUS.OPEN, undefined, done, 9_000)).toEqual({ key: "open" });
  });

  it("offers the dispute only in the window and with 1 tUSDC at stake (AC-14)", () => {
    expect(canDispute(proposal(), 1_000_000n, 8_199)).toBe(true);
    expect(canDispute(proposal(), 999_999n, 8_199)).toBe(false);
    expect(canDispute(proposal(), 1_000_000n, 8_200)).toBe(false);
    expect(canDispute(proposal({ status: "disputed" }), 5_000_000n, 2_000)).toBe(false);
    expect(canDispute(null, 5_000_000n, 2_000)).toBe(false);
  });

  it("writes countdowns, void reasons and decisions in words", () => {
    expect(countdown(3_900)).toBe("1 h 05 min");
    expect(countdown(250)).toBe("4 min 10 s");
    expect(countdown(-5)).toBe("0 min 00 s");
    expect(voidLabel("event_cancelled")).toBe("the event was cancelled");
    expect(voidLabel(null)).toBe("it was voided");
    expect(decisionLine({ decision: "upheld" } as DisputeView)).toContain("upheld");
    expect(decisionLine({ decision: null } as DisputeView)).toBeNull();
  });
});

describe("stepsOf", () => {
  const times = { tradingClosesAt: 100, resolveAt: 200 };
  const clock = (t: number) => `t${t}`;
  it("walks a data market through trading, the reading and the payout", () => {
    const open = stepsOf("direct", { key: "open" }, times, clock);
    expect(open.steps.map((s) => s.label)).toEqual(["Trading", "Reading", "Paid out"]);
    expect(open.steps[0]?.note).toBe("until t100");
    expect(open.active).toBe(0);
    expect(stepsOf("direct", { key: "closed" }, times, clock).active).toBe(1);
    expect(stepsOf("direct", { key: "final", outcome: 0 }, times, clock).active).toBe(2);
  });

  it("puts an optimistic market on its proposal, challenge or final step", () => {
    expect(stepsOf("optimistic", { key: "open" }, times, clock).steps).toHaveLength(5);
    expect(stepsOf("optimistic", { key: "closed" }, times, clock).active).toBe(2);
    const proposed = stepsOf(
      "optimistic",
      { key: "proposed", outcome: 0, endsIn: 60, isEarly: false },
      times,
      clock,
    );
    expect([proposed.active, proposed.tone]).toEqual([3, "normal"]);
    const disputed = stepsOf("optimistic", { key: "disputed", outcome: 0, since: 1 }, times, clock);
    expect([disputed.active, disputed.tone]).toEqual([3, "alert"]);
    const voided = stepsOf("optimistic", { key: "voided", reason: null }, times, clock);
    expect([voided.active, voided.tone]).toEqual([4, "void"]);
  });
});

describe("edge cases (spec 0019 AC-2)", () => {
  it("reads the five cases in a fixed order with a plain outcome", () => {
    const raw = {
      ambiguity: { action: "admin", note: "A dispute goes to the admin." },
      death: { action: "not_applicable", note: "No life decides this." },
      postponement: { action: "resolve_no", note: "Moved past the deadline resolves No." },
      revision: { action: "not_applicable", note: "The first figure counts." },
      source_outage: { action: "wait", note: "The keeper retries." },
    };
    const cases = edgeCasesOf(raw);
    expect(cases.map((c) => c.key)).toEqual([
      "death",
      "postponement",
      "source_outage",
      "revision",
      "ambiguity",
    ]);
    expect(cases[1]).toMatchObject({ label: "If the event is postponed", outcome: "Resolves No" });
  });

  it("leaves out a missing or unknown case and reads nothing from null", () => {
    expect(edgeCasesOf(null)).toEqual([]);
    expect(edgeCasesOf("void")).toEqual([]);
    expect(
      edgeCasesOf({
        death: { action: "refund_half", note: "x" },
        revision: { action: "void", note: "y" },
      }),
    ).toEqual([
      {
        key: "revision",
        label: "If the figure is revised",
        action: "void",
        outcome: "Voided, refunded",
        note: "y",
      },
    ]);
  });
});
