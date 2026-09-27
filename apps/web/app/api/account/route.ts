// GET /api/account[?wallet=…]: a wallet's live SOL + TestUSDC balances (spec 0004),
// for the account page. Public read; the wallet param lets the access-token path
// (no linked wallets in the token) still see its own balances.
import { NextResponse } from "next/server";
import { readBalances } from "@/lib/account";
import { getViewer, viewerWallet } from "@/lib/auth";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (request: Request) => {
  const url = new URL(request.url);
  const param = url.searchParams.get("wallet");
  let wallet = param && param.length >= 32 ? param : undefined;
  if (!wallet) {
    const viewer = await getViewer(request).catch(() => null);
    wallet = viewer ? viewerWallet(viewer)?.address : undefined;
  }
  if (!wallet) return NextResponse.json({ error: "No wallet" }, { status: 400 });
  try {
    return NextResponse.json(await readBalances(wallet));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to read balances" },
      { status: 502 },
    );
  }
});
