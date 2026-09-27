// GET /api/markets[?wallet=…&country=UA&instrumentId=7]: the mirrored on chain
// markets as JSON-safe MarketView DTOs (spec 0010, rows only per spec 0016).
// Public read; the trade UI lists these and trades them via /api/tx/*. With
// `wallet`, each market carries that wallet's positions so Sell and Portfolio
// show real holdings; `country` and `instrumentId` narrow the list (brief, quote card).
import { NextResponse, type NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { listMarkets } from "@/lib/markets";
import { toDto } from "@/features/trade/dto";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const wallet = sp.get("wallet");
  const country = sp.get("country")?.trim() || undefined;
  const instrumentId = sp.get("instrumentId")?.trim() || undefined;
  if (country && !/^[A-Za-z]{2}$/.test(country))
    return NextResponse.json({ error: "country must be ISO2", markets: [] }, { status: 400 });
  if (instrumentId && !/^\d+$/.test(instrumentId))
    return NextResponse.json(
      { error: "instrumentId must be numeric", markets: [] },
      { status: 400 },
    );
  try {
    const markets = await listMarkets(wallet && wallet.length >= 32 ? wallet : undefined, {
      country,
      instrumentId,
    });
    return await jsonResponse(req, { markets: markets.map(toDto) });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to read markets", markets: [] },
      { status: 502 },
    );
  }
});
