import { describe, expect, it } from "vitest";
import { chatUpdate, isChatMessage, mergeMessages } from "./live";
import type { ChatMessageView } from "./types";

const msg = (id: string, body = "hi"): ChatMessageView => ({
  id,
  roomId: "1",
  author: { userId: "u", displayName: "u" },
  body,
  createdAt: "2026-09-23T00:00:00.000Z",
  isDeleted: false,
});

describe("chat over the bus", () => {
  it("builds the engine's Update shape with the message id as the version", () => {
    const u = chatUpdate("global", msg("42"));
    expect(u.channel).toEqual({ Chat: "global" });
    expect(u.seq).toBe(42);
    expect(JSON.parse(u.payload)).toEqual(msg("42"));
  });

  it("accepts only well formed messages from the socket", () => {
    expect(isChatMessage(msg("1"))).toBe(true);
    expect(isChatMessage({ id: 1, body: "x" })).toBe(false);
    expect(isChatMessage(null)).toBe(false);
  });

  it("appends new socket messages and skips ones the history already holds", () => {
    const history = [msg("1"), msg("2")];
    const out = mergeMessages(history, [msg("2"), msg("3"), { junk: true }]);
    expect(out.map((m) => m.id)).toEqual(["1", "2", "3"]);
    expect(mergeMessages(history, [msg("1")])).toBe(history);
  });
});
