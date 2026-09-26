import { describe, expect, it } from "vitest";
import { EXIT_DIRECTION } from "@gev/domain/program";
import { chanceBps, sellGross, totalFee } from "@gev/domain/pool";
import { exitDirection, minPayoutOf, payoutAtChance, validTrigger } from "./exit";

const USD = 1_000_000n;

describe("exit orders in the ticket (spec 0019 AC-32)", () => {
  it("points up for a take profit and down for a stop loss", () => {
    expect(exitDirection(4_000, 7_000)).toBe(EXIT_DIRECTION.atOrAbove);
    expect(exitDirection(4_000, 2_500)).toBe(EXIT_DIRECTION.atOrBelow);
    expect(validTrigger(7_000)).toBe(true);
    expect(validTrigger(50)).toBe(false);
    expect(validTrigger(9_950)).toBe(false);
    expect(validTrigger(70.5)).toBe(false);
  });

  it("estimates the payout at the trigger from the pool as it would stand", () => {
    const q = [30n * USD, 30n * USD];
    // At today's chance (50 %) the estimate is exactly today's sale.
    const now = sellGross(q, 0, 5n * USD);
    expect(payoutAtChance(q, 0, 5_000, 5n * USD, 150)).toBe(now - totalFee(now, 150));
    // At 80 % outcome 0 holds more of the pool, so the same shares pay more.
    const up = payoutAtChance(q, 0, 8_000, 5n * USD, 150);
    expect(up).toBeGreaterThan(now);
    const qi = 60n * USD; // 60^2 / (60^2 + 30^2) = 80 %
    expect(chanceBps([qi, 30n * USD])[0]).toBe(8_000);
    const gross = sellGross([qi, 30n * USD], 0, 5n * USD);
    expect(up).toBe(gross - totalFee(gross, 150));
    // More shares than the pool would hold at the trigger: no estimate.
    expect(payoutAtChance(q, 0, 1_000, 50n * USD, 150)).toBe(0n);
    expect(minPayoutOf(1_000n * USD)).toBe(900n * USD);
  });
});
