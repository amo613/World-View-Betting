// GET /api/prices: every active stock and crypto instrument with its latest
// stored quote (spec 0016 market sources), for the prices section. Rows only;
// the engine ingests the quotes. 503 while the database is unreachable.
import { NextResponse } from "next/server";
import { jsonResponse } from "@/lib/json";
import { listPrices } from "@/lib/prices";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: Request) => {
  try {
    const { rows, job } = await listPrices();
    return await jsonResponse(req, { instruments: rows, job, asOf: Math.floor(Date.now() / 1000) });
  } catch {
    return NextResponse.json({ error: "database unavailable", instruments: [] }, { status: 503 });
  }
});
