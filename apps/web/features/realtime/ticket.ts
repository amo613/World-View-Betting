// Socket tickets (spec 0020 AC-21): minted from a verified Privy session and sent
// over the socket, so private channels (a wallet's portfolio, the user's inbox) flow
// only to their owner. `base64url(payload).base64url(HMAC-SHA256(payload, secret))`
// with the payload `{sub, wallets, exp}`; the engine verifies it
// (apps/engine/src/protection/tickets.rs, the same test vector). Server only.
import { createHmac } from "node:crypto";

/** A ticket lives 10 minutes; the socket asks for a new one on `auth_expired`. */
export const TICKET_SECS = 600;

export interface TicketClaims {
  sub: string;
  wallets: string[];
  exp: number;
}

export function signTicket(secret: string, claims: TicketClaims): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: claims.sub, wallets: claims.wallets, exp: claims.exp }),
  );
  const sig = createHmac("sha256", secret).update(payload).digest();
  return `${payload.toString("base64url")}.${sig.toString("base64url")}`;
}

/** The signing secret: the first of `SOCKET_TICKET_SECRET` (`current,next` in a rotation). */
export function ticketSecret(env = process.env.SOCKET_TICKET_SECRET): string | null {
  return (
    env
      ?.split(",")
      .map((s) => s.trim())
      .find(Boolean) ?? null
  );
}
