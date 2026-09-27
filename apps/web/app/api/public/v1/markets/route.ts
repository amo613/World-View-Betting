// GET /api/public/v1/markets: markets with their chances (spec 0019 AC-30).
import type { NextRequest } from "next/server";
import { json, limited, originOf, preflight } from "@/features/public-api/respond";
import { publicMarkets } from "@/features/public-api/reads";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export const GET = protect("public_api", (req: NextRequest) => {
  return limited(req, async () => {
    const q = Object.fromEntries(req.nextUrl.searchParams);
    return json({ markets: await publicMarkets(q, originOf(req)) });
  });
});
