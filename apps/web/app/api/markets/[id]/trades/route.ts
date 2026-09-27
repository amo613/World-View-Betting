// GET /api/markets/[id]/trades: the market's latest 30 trades from the mirror rows,
// newest first (the popup's trade tape; later trades arrive on `market:{id}:trades`).
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import type { TradeItemDto } from "@/features/trade/activity";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

interface Row {
  wallet: string;
  outcome: number;
  side: string;
  shares: string | null;
  cost: string | null;
  prices: number[] | null;
  sig: string;
  at: string | number;
}

export const GET = protect(
  "public_read",
  async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    let rows: Row[];
    try {
      rows = (
        await getDb().execute(sql`
        select t.wallet_pubkey as wallet, t.outcome_index as outcome, t.side::text as side,
               t.shares::text as shares, t.cost::text as cost, t.prices_after as prices, t.tx_sig as sig,
               extract(epoch from t.created_at)::bigint as at
        from trades t join markets m on m.id = t.market_id
        where m.market_id = ${id}::numeric order by t.created_at desc limit 30`)
      ).rows as unknown as Row[];
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
    const trades: TradeItemDto[] = rows.map((r) => ({
      wallet: r.wallet,
      outcome: r.outcome,
      side: r.side === "sell" ? "sell" : "buy",
      amount: r.cost ?? "0",
      shares: r.shares ?? "0",
      chanceAfterBps: r.prices?.[r.outcome] ?? null,
      txSig: r.sig,
      at: Number(r.at),
    }));
    return NextResponse.json({ trades });
  },
);
