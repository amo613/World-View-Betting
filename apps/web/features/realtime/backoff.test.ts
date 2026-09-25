import { describe, expect, it } from "vitest";
import { backoffDelayMs } from "./backoff";

describe("backoffDelayMs (spec 0012 AC-15)", () => {
  it("is bounded by the cap for a given attempt, and grows the cap with attempts", () => {
    expect(backoffDelayMs(0, 500, 15_000, () => 1)).toBe(500);
    expect(backoffDelayMs(1, 500, 15_000, () => 1)).toBe(1_000);
    expect(backoffDelayMs(2, 500, 15_000, () => 1)).toBe(2_000);
  });

  it("never exceeds maxMs even at a large attempt count (a reconnect herd stays bounded)", () => {
    expect(backoffDelayMs(20, 500, 15_000, () => 1)).toBe(15_000);
  });

  it("full jitter: zero random gives zero delay, never negative", () => {
    expect(backoffDelayMs(3, 500, 15_000, () => 0)).toBe(0);
  });

  it("a negative attempt is clamped to attempt 0", () => {
    expect(backoffDelayMs(-5, 500, 15_000, () => 1)).toBe(500);
  });

  it("spreads two clients differently given different random draws (the anti-herd property)", () => {
    const a = backoffDelayMs(2, 500, 15_000, () => 0.2);
    const b = backoffDelayMs(2, 500, 15_000, () => 0.8);
    expect(a).not.toBe(b);
  });
});
