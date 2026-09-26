// The pure half of the submit path mirror (spec 0016 data flow child, spec 0018):
// decoded events become row intents keyed by the transaction. The SQL half runs
// against the Railway database in the live verification.
import { describe, expect, it } from "vitest";
import { outcomeCountFromQ, planMirror } from "./chain-ingest";

// Stand-ins for what Anchor's parser returns: pubkeys expose toBase58, u64s are BN-like.
const pk = (s: string) => ({ toBase58: () => s });
const bn = (v: bigint | number) => ({ toString: () => String(v) });
const q8 = (...v: bigint[]) => [...v, ...new Array(8 - v.length).fill(0n)].map(bn);

const traded = (kind: number, extra: Record<string, unknown> = {}) => ({
  name: "traded",
  data: {
    market: pk("MKT"),
    owner: pk("WALLET"),
    outcome: 0,
    kind,
    shares: bn(11_820_000n),
    amount: bn(10_000_000n),
    priceBps: 8_460,
    fee: bn(150_000n),
    poolFee: bn(37_500n),
    creatorFee: bn(37_500n),
    reserveFee: bn(50_000n),
    treasuryFee: bn(25_000n),
    costBasisRemoved: bn(0n),
    pricesBpsAfter: [8_260, 1_739, 0, 0, 0, 0, 0, 0],
    qAfter: q8(21_820_000n, 10_000_000n),
    poolAmountAfter: bn(23_992_136n),
    bonusAmountAfter: bn(37_500n),
    sharesAfter: bn(11_820_000n),
    costBasisAfter: bn(9_850_000n),
    ...extra,
  },
});

describe("outcomeCountFromQ", () => {
  it("counts the live slots and never fewer than two", () => {
    expect(outcomeCountFromQ(["5", "4", "0", "0"])).toBe(2);
    expect(outcomeCountFromQ(["5", "4", "3", "0"])).toBe(3);
    expect(outcomeCountFromQ(["0", "0"])).toBe(2);
    expect(outcomeCountFromQ(new Array(8).fill("1"))).toBe(8);
  });
});

describe("planMirror (spec 0018 pools)", () => {
  it("maps a Traded event to a trade row with the fee parts, the position and the pool after", () => {
    const plan = planMirror([traded(0)]);
    expect(plan.trades).toHaveLength(1);
    const t = plan.trades[0]!;
    expect(t).toMatchObject({
      marketPubkey: "MKT",
      walletPubkey: "WALLET",
      outcomeIndex: 0,
      side: "buy",
      shares: "11820000",
      cost: "10000000",
      poolFee: "37500",
      creatorFee: "37500",
      protocolFee: "75000", // reserve + treasury: the platform part
      pricesAfter: [8_260, 1_739],
      qAfter: ["21820000", "10000000"],
      poolAmountAfter: "23992136",
      bonusAmountAfter: "37500",
      sharesAfter: "11820000",
      costBasisAfter: "9850000",
    });
  });

  it("a sell has kind 1 and carries cost_basis_removed", () => {
    const plan = planMirror([traded(1, { costBasisRemoved: bn(4_925_000n) })]);
    expect(plan.trades[0]).toMatchObject({ side: "sell", costBasisRemoved: "4925000" });
  });

  it("a Claimed with outcome 255 is a refund, otherwise a claim, both with the cost basis", () => {
    const base = {
      market: pk("MKT"),
      owner: pk("W"),
      payout: bn(7),
      sharesRedeemed: bn(0),
      costBasis: bn(5),
      timestamp: 1,
    };
    const plan = planMirror([
      { name: "claimed", data: { ...base, outcome: 255 } },
      { name: "claimed", data: { ...base, outcome: 1, sharesRedeemed: bn(3) } },
    ]);
    expect(plan.refunds).toEqual([
      { marketPubkey: "MKT", walletPubkey: "W", amount: "7", costBasis: "5" },
    ]);
    expect(plan.claims).toEqual([
      {
        marketPubkey: "MKT",
        walletPubkey: "W",
        outcomeIndex: 1,
        sharesRedeemed: "3",
        payout: "7",
        costBasis: "5",
      },
    ]);
  });

  it("finalizations carry the settlement, halts the hold kind, disputes the reason hash", () => {
    const plan = planMirror([
      {
        name: "marketResolved",
        data: {
          market: pk("M1"),
          winningOutcome: 1,
          observedValue: bn(42),
          path: 0,
          pot: bn(30),
          payoutMode: 1,
          winPot: bn(30),
          winDivisor: bn(20),
          refundPot: bn(2),
          refundDivisor: bn(9),
          seedDue: bn(14),
        },
      },
      {
        name: "marketVoided",
        data: {
          market: pk("M2"),
          reason: 6,
          pot: bn(20),
          refundPot: bn(10),
          refundDivisor: bn(10),
          seedDue: bn(10),
        },
      },
      { name: "marketStatusChanged", data: { market: pk("M3"), status: 1, holdKind: 1 } },
      {
        name: "proposalDisputed",
        data: {
          market: pk("M4"),
          proposal: pk("P"),
          round: 0,
          disputer: pk("D"),
          bond: bn(10_000_000),
          reasonHash: new Array(32).fill(171),
          disputedAt: bn(99),
        },
      },
      {
        name: "sessionCreated",
        data: { owner: pk("W"), sessionKey: pk("K"), expiresTs: bn(9), maxSpendUsd: bn(8) },
      },
      { name: "sessionRevoked", data: { owner: pk("W"), sessionKey: pk("K"), spentUsd: bn(3) } },
    ]);
    expect(plan.marketFinal).toEqual([
      {
        marketPubkey: "M1",
        status: "resolved",
        winningOutcome: 1,
        payoutMode: 1,
        winPot: "30",
        winDivisor: "20",
        refundPot: "2",
        refundDivisor: "9",
        seedDue: "14",
      },
      {
        marketPubkey: "M2",
        status: "voided",
        payoutMode: 2,
        winPot: "0",
        winDivisor: "0",
        refundPot: "10",
        refundDivisor: "10",
        seedDue: "10",
      },
    ]);
    expect(plan.marketHold).toEqual([{ marketPubkey: "M3", status: 1, holdKind: 1 }]);
    expect(plan.disputes).toEqual([
      {
        marketPubkey: "M4",
        round: 0,
        disputer: "D",
        bond: "10000000",
        reasonSha256: "ab".repeat(32),
        disputedAt: 99,
      },
    ]);
    expect(plan.sessionsCreated).toEqual([
      { sessionPubkey: "K", walletPubkey: "W", expiresTs: 9, maxSpendE6: "8" },
    ]);
    expect(plan.sessionsRevoked).toEqual([{ sessionPubkey: "K", walletPubkey: "W", spentE6: "3" }]);
    expect(plan.decisions).toEqual([]);
  });

  it("an admin decision carries its outcome (255 means none) and both bond payouts (spec 0017 AC-17)", () => {
    const plan = planMirror([
      {
        name: "disputeDecided",
        data: {
          market: pk("M5"),
          proposal: pk("P"),
          round: 1,
          decision: 2,
          outcome: 1,
          toDisputer: bn(15_000_000),
          toReserve: bn(5_000_000),
          timestamp: bn(700),
        },
      },
      {
        name: "disputeDecided",
        data: {
          market: pk("M6"),
          proposal: pk("P"),
          round: 0,
          decision: 3,
          outcome: 255,
          toDisputer: bn(15_000_000),
          toReserve: bn(5_000_000),
          timestamp: bn(800),
        },
      },
    ]);
    expect(plan.decisions).toEqual([
      {
        marketPubkey: "M5",
        round: 1,
        decision: 2,
        outcome: 1,
        toDisputer: "15000000",
        toReserve: "5000000",
        timestamp: 700,
      },
      {
        marketPubkey: "M6",
        round: 0,
        decision: 3,
        outcome: null,
        toDisputer: "15000000",
        toReserve: "5000000",
        timestamp: 800,
      },
    ]);
  });

  it("maps the exit order events (spec 0019 AC-32)", () => {
    const plan = planMirror([
      {
        name: "exitOrderPlaced",
        data: {
          market: "M7",
          owner: "W1",
          outcome: 1,
          direction: 0,
          triggerBps: 7_000,
          shares: bn(5_000_000),
          minPayout: bn(3_000_000),
          timestamp: bn(900),
        },
      },
      { name: "exitOrderCancelled", data: { market: "M7", owner: "W2", outcome: 0, direction: 1 } },
      {
        name: "exitOrderExecuted",
        data: { market: "M7", owner: "W1", outcome: 1, direction: 0, payout: bn(3_400_000) },
      },
    ]);
    expect(plan.exitOrders).toEqual([
      {
        marketPubkey: "M7",
        walletPubkey: "W1",
        outcomeIndex: 1,
        direction: 0,
        status: "open",
        triggerBps: 7_000,
        shares: "5000000",
        minPayout: "3000000",
      },
      {
        marketPubkey: "M7",
        walletPubkey: "W2",
        outcomeIndex: 0,
        direction: 1,
        status: "cancelled",
        payout: undefined,
      },
      {
        marketPubkey: "M7",
        walletPubkey: "W1",
        outcomeIndex: 1,
        direction: 0,
        status: "executed",
        payout: "3400000",
      },
    ]);
  });
});
