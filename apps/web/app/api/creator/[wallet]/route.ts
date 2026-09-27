// GET /api/creator/[wallet]: a creator's public profile (spec 0019 AC-15); 404
// when the wallet has no profile or keeps it private.
import { NextResponse } from "next/server";
import { readCreator } from "@/features/creator/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect(
  "public_read",
  async (_req: Request, { params }: { params: Promise<{ wallet: string }> }) => {
    const { wallet } = await params;
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet))
      return NextResponse.json({ error: "wallet required" }, { status: 400 });
    try {
      const p = await readCreator(wallet);
      return p
        ? NextResponse.json(p)
        : NextResponse.json({ error: "This profile is private" }, { status: 404 });
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
  },
);
