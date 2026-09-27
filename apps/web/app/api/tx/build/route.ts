// POST /api/tx/build: build an unsigned transaction for the signed-in owner (spec
// 0004/0011). The server verifies the Privy identity token and that the address
// belongs to that user, then builds via @gev/domain. The client signs with the
// Privy wallet and returns it to /api/tx/execute.
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { getViewer, ownsAddress } from "@/lib/auth";
import {
  TradeRefused,
  buildBuy,
  buildCancelExit,
  buildClaim,
  buildCreateSession,
  buildDispute,
  buildPlaceExit,
  buildRevokeSession,
  buildSell,
  type BuiltTx,
} from "@/lib/tx";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const e6 = z.string().regex(/^\d+$/);
const schema = z.object({
  kind: z.enum([
    "buy",
    "sell",
    "claim",
    "create_session",
    "revoke_session",
    "dispute",
    "place_exit",
    "cancel_exit",
  ]),
  address: z.string().min(32),
  marketId: z.string().regex(/^\d+$/).optional(),
  outcome: z.number().int().min(0).max(7).optional(),
  amountE6: e6.optional(),
  sharesE6: e6.optional(),
  minOutE6: e6.optional(),
  /** buy/sell: the browser session key that signs (spec 0016 AC-12); create/revoke: the key in question. */
  sessionPubkey: z.string().optional(),
  expiresTs: z.number().int().positive().optional(),
  /** create_session: the previous key to revoke in the same transaction (AC-11b). */
  previousSessionPubkey: z.string().optional(),
  /** create/revoke: whether the browser still holds the key being revoked (then its SOL is swept). */
  hasLocalKey: z.boolean().optional(),
  /** dispute: the reason, stored off chain; its sha256 goes on chain (spec 0017 AC-14). */
  reason: z.string().max(2_000).optional(),
  /** place_exit: the trigger chance (spec 0019 AC-32); cancel_exit: the order's direction. */
  triggerBps: z.number().int().min(1).max(9_999).optional(),
  direction: z.number().int().min(0).max(1).optional(),
});

const need = <T>(v: T | undefined, what: string): T => {
  if (v === undefined) throw new Error(`${what} required`);
  return v;
};

export const POST = protect("money", async (request: Request) => {
  const viewer = await getViewer(request);
  if (!viewer) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const b = parsed.data;
  // Enforce wallet ownership when the identity token gave us the user's wallets.
  // With only an access token (no linked_accounts), the client-side Privy
  // signature is the real gate — a wrong address just yields an unsignable tx.
  if (viewer.wallets.length > 0 && !ownsAddress(viewer, b.address)) {
    return NextResponse.json(
      { error: "Address does not belong to the signed-in user" },
      { status: 403 },
    );
  }

  const owner = new PublicKey(b.address);
  try {
    let built: BuiltTx;
    switch (b.kind) {
      case "buy":
        built = await buildBuy(
          owner,
          BigInt(need(b.marketId, "marketId")),
          b.outcome ?? 0,
          BigInt(need(b.amountE6, "amountE6")),
          BigInt(b.minOutE6 ?? "0"),
          b.sessionPubkey ? new PublicKey(b.sessionPubkey) : null,
        );
        break;
      case "sell":
        built = await buildSell(
          owner,
          BigInt(need(b.marketId, "marketId")),
          b.outcome ?? 0,
          BigInt(need(b.sharesE6, "sharesE6")),
          BigInt(b.minOutE6 ?? "0"),
          b.sessionPubkey ? new PublicKey(b.sessionPubkey) : null,
        );
        break;
      case "claim":
        built = await buildClaim(owner, BigInt(need(b.marketId, "marketId")));
        break;
      case "create_session":
        built = await buildCreateSession(
          owner,
          new PublicKey(need(b.sessionPubkey, "sessionPubkey")),
          need(b.expiresTs, "expiresTs"),
          b.previousSessionPubkey ? new PublicKey(b.previousSessionPubkey) : null,
          b.hasLocalKey ?? false,
        );
        break;
      case "revoke_session":
        built = await buildRevokeSession(
          owner,
          new PublicKey(need(b.sessionPubkey, "sessionPubkey")),
          b.hasLocalKey ?? false,
        );
        break;
      case "place_exit":
        built = await buildPlaceExit(
          owner,
          BigInt(need(b.marketId, "marketId")),
          b.outcome ?? 0,
          need(b.triggerBps, "triggerBps"),
          BigInt(need(b.sharesE6, "sharesE6")),
          b.sessionPubkey ? new PublicKey(b.sessionPubkey) : null,
        );
        break;
      case "cancel_exit":
        built = await buildCancelExit(
          owner,
          BigInt(need(b.marketId, "marketId")),
          b.outcome ?? 0,
          need(b.direction, "direction"),
          b.sessionPubkey ? new PublicKey(b.sessionPubkey) : null,
        );
        break;
      case "dispute":
        built = await buildDispute(
          owner,
          BigInt(need(b.marketId, "marketId")),
          need(b.reason, "reason"),
        );
        break;
    }
    return NextResponse.json(built);
  } catch (err) {
    // A refused trade (halted, closed, too small) answers 409 with its sentence.
    const status = err instanceof TradeRefused ? 409 : 400;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid request" },
      { status },
    );
  }
});
