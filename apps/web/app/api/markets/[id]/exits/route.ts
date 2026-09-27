// GET /api/markets/[id]/exits?wallet=: a wallet's open exit orders on this market
// (spec 0019 AC-32), from the mirror (the ExitOrder events; the keeper crank
// executes the orders on chain).
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import type { ExitOrderDto } from "@/features/trade/exit";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

interface Row {
  outcome: number;
  direction: number;
  trigger: number;
  shares: string;
  min: string;
  at: string | number;
}

export const GET = protect(
  "public_read",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet))
      return NextResponse.json({ error: "wallet required" }, { status: 400 });
    try {
      const rows = (
        await getDb().execute(sql`
        select e.outcome_index as outcome, e.direction, e.trigger_bps as trigger,
               e.shares::text as shares, e.min_payout::text as min,
               extract(epoch from e.updated_at)::bigint as at
        from exit_orders e join markets m on m.id = e.market_id
        where m.market_id = ${id}::numeric and e.wallet_pubkey = ${wallet} and e.status = 'open'
        order by e.outcome_index, e.direction`)
      ).rows as unknown as Row[];
      const orders: ExitOrderDto[] = rows.map((r) => ({
        outcome: Number(r.outcome),
        direction: Number(r.direction),
        triggerBps: Number(r.trigger),
        sharesE6: r.shares,
        minPayoutE6: r.min,
        createdTs: Number(r.at),
      }));
      return NextResponse.json({ orders }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return NextResponse.json({ error: "unavailable" }, { status: 503 });
    }
  },
);
