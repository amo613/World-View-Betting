// POST /api/tx/execute: send a client-signed transaction, confirm by polling, then
// mirror it (build on the server, sign on the client, send on the server, spec
// 0004; "whoever sends, writes", spec 0016). The server never holds a user key.
// A program failure (simulation or on chain) answers 409 with the IDL code and
// text (lib/program-error.ts, TikTok Battle Bet parity); anything else is a 502
// with the server's own message. The mirror is written from the confirmed
// transaction's events in this same request (lib/execute.ts), so the caller's next
// read sees its own trade; on a mirror failure a mirror_backlog row is queued and
// the engine drains it.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getViewer } from "@/lib/auth";
import { executeSigned } from "@/lib/execute";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const schema = z.object({
  signedTransaction: z.string().min(1),
  lastValidBlockHeight: z.number().int().positive(),
  marketId: z.string().regex(/^\d+$/).optional(),
  sessionPubkey: z.string().min(32).optional(),
  disputeReason: z.string().max(2_000).optional(),
});

export const POST = protect("money", async (request: Request) => {
  const viewer = await getViewer(request);
  if (!viewer) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const r = await executeSigned(parsed.data);
  if (!r.ok)
    return NextResponse.json(
      r.code === undefined ? { error: r.error } : { error: r.error, code: r.code },
      { status: r.httpStatus },
    );
  return NextResponse.json({ signature: r.signature, mirrored: r.mirrored, events: r.events });
});
