import { describe, expect, it } from "vitest";
import { urgencyClass } from "./live";

describe("urgency", () => {
  it("turns amber under an hour and red under ten minutes", () => {
    expect(urgencyClass(10_000, 0)).toBe("text-content-muted");
    expect(urgencyClass(3_599, 0)).toBe("text-signal");
    expect(urgencyClass(599, 0)).toBe("text-no");
    expect(urgencyClass(0, 10)).toBe("text-content-muted");
  });
});
