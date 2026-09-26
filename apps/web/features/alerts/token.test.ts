import { describe, expect, it } from "vitest";
import { inboxToken } from "./token";

describe("inbox token (spec 0019 AC-23)", () => {
  it("matches the engine's token byte for byte", () => {
    // The same vector as apps/engine/src/alerts/rules.rs.
    expect(inboxToken("s3cret", "did:privy:abc")).toBe("208dcac99430a770a92ac5a43afda981");
  });
});
