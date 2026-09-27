// GET /api/realtime/ticket (spec 0020 AC-21): a 10 minute socket ticket for the signed
// in user, which the browser sends over the socket to read its own portfolio and
// inbox channels. Never in a URL, so never in an access log.
import { NextResponse } from "next/server";
import { getViewer } from "@/lib/auth";
import { protect } from "@/features/protection/protect";
import { TICKET_SECS, signTicket, ticketSecret } from "@/features/realtime/ticket";

export const dynamic = "force-dynamic";

export const GET = protect("social", async (req: Request) => {
  const viewer = await getViewer(req);
  if (!viewer) return NextResponse.json({ error: "sign in required" }, { status: 401 });
  const secret = ticketSecret();
  if (!secret) return NextResponse.json({ error: "tickets unavailable" }, { status: 503 });
  const exp = Math.floor(Date.now() / 1000) + TICKET_SECS;
  const ticket = signTicket(secret, {
    sub: viewer.userId,
    wallets: viewer.wallets.map((w) => w.address),
    exp,
  });
  return NextResponse.json({ ticket, exp }, { headers: { "cache-control": "no-store" } });
});
