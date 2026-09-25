import { describe, expect, it } from "vitest";
import { HINTS_PER_HOUR, HINTS_PER_MARKET, hintUrl } from "./hints";

describe("user hints (spec 0017 AC-21, AC-6)", () => {
  it("takes only full http and https links without credentials", () => {
    expect(hintUrl("https://www.whitehouse.gov/releases/2026/09/x")?.hostname).toBe(
      "www.whitehouse.gov",
    );
    expect(hintUrl("http://example.com")).not.toBeNull();
    for (const bad of [
      "ftp://x.com",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://u:p@x.com",
      "not a link",
      `https://x.com/${"a".repeat(2_001)}`,
    ])
      expect(hintUrl(bad)).toBeNull();
  });

  it("limits a user to 10 links an hour and 3 per market", () => {
    expect([HINTS_PER_HOUR, HINTS_PER_MARKET]).toEqual([10, 3]);
  });
});
