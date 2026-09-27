// GET /api/session?wallet=…&key=…: the trading session read from the chain
// (TikTok Battle Bet parity: the Session PDA and the key's SOL are the truth, the
// `sessions` mirror is history). With `key` (the key this browser holds) the PDA
// for (wallet, key) is fetched; without it, the newest unrevoked mirror row names
// the key another device may hold, and that PDA is verified on chain too.
// Response: `{ session: SessionDto | null }`; null means no session for that key.
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { fetchSessionChain } from "@/lib/chain-reads";
import { getDb } from "@/lib/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export interface SessionDto {
  sessionPubkey: string;
  walletPubkey: string;
  expiresTs: number;
  maxSpendE6: string;
  spentE6: string;
  solLamports: string;
  /** Always true: only sessions found on chain are returned. */
  onChain: true;
}

const isKey = (v: string | null): v is string => !!v && v.length >= 32 && v.length <= 44;

async function mirroredKey(wallet: string): Promise<string | null> {
  try {
    const rows = (
      await getDb().execute(sql`
        select session_pubkey from sessions
        where wallet_pubkey = ${wallet} and revoked_at is null and expires_ts > extract(epoch from now())
        order by expires_ts desc limit 1`)
    ).rows as unknown as { session_pubkey: string }[];
    return rows[0]?.session_pubkey ?? null;
  } catch {
    return null;
  }
}

export const GET = protect("public_read", async (req: NextRequest) => {
  const wallet = req.nextUrl.searchParams.get("wallet");
  if (!isKey(wallet)) return NextResponse.json({ error: "wallet required" }, { status: 400 });
  const param = req.nextUrl.searchParams.get("key");
  const key = isKey(param) ? param : await mirroredKey(wallet);
  if (!key) return NextResponse.json({ session: null });
  try {
    const s = await fetchSessionChain(wallet, key);
    const session: SessionDto | null =
      s && s.owner === wallet
        ? {
            sessionPubkey: s.sessionPubkey,
            walletPubkey: s.owner,
            expiresTs: s.expiresTs,
            maxSpendE6: s.maxSpendE6.toString(),
            spentE6: s.spentE6.toString(),
            solLamports: s.solLamports.toString(),
            onChain: true,
          }
        : null;
    return NextResponse.json({ session });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "chain unavailable" },
      { status: 502 },
    );
  }
});
