// Socket tickets (spec 0020 AC-21): byte for byte what the engine verifies.
import { describe, expect, it } from "vitest";
import { signTicket, ticketSecret } from "./ticket";

/** The same vector as apps/engine/src/protection/tickets.rs. */
const VECTOR =
  "eyJzdWIiOiJkaWQ6cHJpdnk6YWJjIiwid2FsbGV0cyI6WyJBNXU4elhva0RITGlWN0R4RWhaQVhaSlVQektwWk5GaTNVdzJrRktYRzNCWiJdLCJleHAiOjE3OTAwMDA2MDB9.lQJ9C7Prw4Ro7izTT0QqYaCttXaabW-5yPpWAkzU0ag";

describe("socket tickets", () => {
  it("signs exactly what the engine verifies", () => {
    expect(
      signTicket("test-ticket-secret", {
        sub: "did:privy:abc",
        wallets: ["A5u8zXokDHLiV7DxEhZAXZJUPzKpZNFi3Uw2kFKXG3BZ"],
        exp: 1_790_000_600,
      }),
    ).toBe(VECTOR);
  });

  it("signs with the current secret of a rotation", () => {
    expect(ticketSecret(" new , old ")).toBe("new");
    expect(ticketSecret("")).toBeNull();
    expect(ticketSecret(undefined)).toBeNull();
  });
});
