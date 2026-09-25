// Chat over the engine's WebSocket (spec 0013 with spec 0012's channels): a
// posted message is written to Postgres and then published on the bus topic
// `room:{room}:chat` (Redis pub/sub, the engine's Bus subscribes `room:*` and
// fans out to every socket subscribed to that channel). The wire form is the
// engine's `Update` (serde externally tagged enum: `{"channel":{"Chat":"global"},
// "seq":<message id>,"payload":<message JSON>}`); the seq is the message id so
// the client's version rule (a delta at or below the last seen id is dropped)
// deduplicates a message that also came back through the history fetch.
import type { ChatMessageView } from "./types";

export interface ChatUpdate {
  channel: { Chat: string };
  seq: number;
  payload: string;
}

/** The bus update for a message in a room. */
export function chatUpdate(room: string, message: ChatMessageView): ChatUpdate {
  return { channel: { Chat: room }, seq: Number(message.id), payload: JSON.stringify(message) };
}

/** True when a channel patch is a chat message (the trust boundary for socket frames). */
export function isChatMessage(v: unknown): v is ChatMessageView {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === "string" &&
    typeof m.roomId === "string" &&
    typeof m.body === "string" &&
    typeof m.createdAt === "string" &&
    !!m.author &&
    typeof m.author === "object"
  );
}

/** Append socket messages to the history, newest last, without duplicates (by id). */
export function mergeMessages(history: ChatMessageView[], incoming: unknown[]): ChatMessageView[] {
  const seen = new Set(history.map((m) => m.id));
  const added: ChatMessageView[] = [];
  for (const v of incoming) {
    if (!isChatMessage(v) || seen.has(v.id)) continue;
    seen.add(v.id);
    added.push(v);
  }
  return added.length ? [...history, ...added] : history;
}
