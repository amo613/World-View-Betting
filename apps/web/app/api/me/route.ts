// Who is the signed-in viewer, and are they an admin? Server-verified from the
// Privy identity token (spec 0015): the client uses this to decide whether to
// show the admin console at all. The admin API routes are independently gated,
// so this only controls what a non-admin even sees — never the source of truth
// for authorization.
import { NextResponse } from "next/server";
import { getViewer, viewerWallet } from "@/lib/auth";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: Request) => {
  const viewer = await getViewer(req);
  if (!viewer) return NextResponse.json({ authenticated: false, isAdmin: false });
  const admin = process.env.SOLANA_ADMIN_PUBKEY;
  const isAdmin = !!admin && viewer.wallets.some((w) => w.address === admin);
  return NextResponse.json({
    authenticated: true,
    userId: viewer.userId,
    address: viewerWallet(viewer)?.address ?? null,
    isAdmin,
  });
});
