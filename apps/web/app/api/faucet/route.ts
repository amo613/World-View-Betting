// POST /api/faucet: mint 1,000 devnet TestUSDC AND top up SOL so a fresh wallet
// can pay its own transaction fees (spec 0004 AC-1/AC-2). The admin key (mint
// authority) signs server-side; the user proves who they are via Privy. Our own
// rate limiter (faucet_grants + a per-user advisory lock) enforces a cooldown —
// no third-party limiter.
import { NextResponse } from "next/server";
import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { and, eq, gt, sql } from "drizzle-orm";
import { faucetGrants } from "@gev/db";
import { getViewer, ownsAddress, viewerWallet } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getDevnetConnection } from "@/lib/solana";
import { loadAdminKeypair } from "@/lib/server-keys";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const FAUCET_E6 = 1_000n * 1_000_000n; // 1,000 tUSDC
const SOL_TOPUP = Math.round(0.25 * LAMPORTS_PER_SOL);
const MIN_SOL = Math.round(0.05 * LAMPORTS_PER_SOL); // only top up a low balance
const COOLDOWN_SECS = 8 * 3_600;

export const POST = protect("money", async (request: Request) => {
  const viewer = await getViewer(request);
  if (!viewer) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  // Only a wallet of the verified login is funded (spec 0019 AC-16): a named address
  // must be one of the viewer's own, so test money cannot be farmed into the leaderboard.
  const body = (await request.json().catch(() => ({}))) as { address?: string };
  const named = typeof body.address === "string" ? body.address : null;
  if (named && !ownsAddress(viewer, named))
    return NextResponse.json({ error: "That wallet is not yours" }, { status: 403 });
  const address = named ?? viewerWallet(viewer)?.address ?? null;
  if (!address) return NextResponse.json({ error: "No wallet to fund" }, { status: 400 });
  let owner: PublicKey;
  try {
    owner = new PublicKey(address);
  } catch {
    return NextResponse.json({ error: "Invalid wallet address" }, { status: 400 });
  }

  // Rate limit: serialize per user with an advisory lock, refuse inside the
  // cooldown, and reserve the grant row. If the DB is unreachable on devnet we
  // proceed rather than block testing (logged).
  try {
    const allowed = await getDb().transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${viewer.userId}))`);
      const since = new Date(Date.now() - COOLDOWN_SECS * 1_000);
      const recent = await tx
        .select({ id: faucetGrants.id })
        .from(faucetGrants)
        .where(and(eq(faucetGrants.userId, viewer.userId), gt(faucetGrants.createdAt, since)))
        .limit(1);
      if (recent.length > 0) return false;
      await tx.insert(faucetGrants).values({
        userId: viewer.userId,
        wallet: address,
        usdcE6: FAUCET_E6.toString(),
        solLamports: SOL_TOPUP.toString(),
      });
      return true;
    });
    if (!allowed)
      return NextResponse.json({ error: "Faucet cooldown — try again later" }, { status: 429 });
  } catch (e) {
    console.warn(
      "[faucet] rate-limit DB unavailable, proceeding on devnet:",
      e instanceof Error ? e.message : e,
    );
  }

  try {
    const mint = new PublicKey(process.env.TESTUSDC_MINT ?? "");
    const admin = loadAdminKeypair();
    const conn = getDevnetConnection();
    const ata = await getOrCreateAssociatedTokenAccount(conn, admin, mint, owner);
    const signature = await mintTo(conn, admin, mint, ata.address, admin, FAUCET_E6);
    let solSig: string | null = null;
    if ((await conn.getBalance(owner)) < MIN_SOL) {
      const tx = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: admin.publicKey,
          toPubkey: owner,
          lamports: SOL_TOPUP,
        }),
      );
      solSig = await sendAndConfirmTransaction(conn, tx, [admin]);
    }
    return NextResponse.json({ ok: true, amountE6: FAUCET_E6.toString(), signature, solSig });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Faucet failed" },
      { status: 500 },
    );
  }
});
