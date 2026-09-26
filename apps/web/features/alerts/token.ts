// The inbox channel token (spec 0019 AC-23): HMAC-SHA256 of "inbox:<user id>" under
// the engine's shared secret, the first 16 bytes in hex, exactly as the engine
// computes it (apps/engine/src/alerts/rules.rs inbox_token). Server only.
import { createHmac } from "node:crypto";

export function inboxToken(secret: string, userId: string): string {
  return createHmac("sha256", secret).update(`inbox:${userId}`).digest("hex").slice(0, 32);
}
