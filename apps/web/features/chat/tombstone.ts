// Soft-delete / tombstone rendering (spec 0013 AC-11). Mirrors the engine's
// `apps/engine/src/social/mod.rs::redact` exactly (kept for reference, not
// imported): a hidden message's body becomes a fixed tombstone string, the
// author is kept so the thread still reads, and history already excludes
// hidden rows server side — this is the defense-in-depth client render path
// for a message that arrives (or is later marked) hidden over a live channel.
import type { ChatMessageView } from "./types";

export const TOMBSTONE_BODY = "[message removed]";

export function redactMessage(message: ChatMessageView): ChatMessageView {
  if (!message.isDeleted) return message;
  return { ...message, body: TOMBSTONE_BODY };
}
