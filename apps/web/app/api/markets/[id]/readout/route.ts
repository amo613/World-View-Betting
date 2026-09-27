// GET /api/markets/[id]/readout: what decides a market and where it stands now
// (spec 0019 AC-9), from the engine's `/oracle/readout/{id}` (cached there 60 s):
// the source, the query and line, one live reading through the resolving adapter,
// the grace and revision rule, and after resolution the deciding value.
import { NextResponse } from "next/server";
import { engineUrl } from "@/lib/engine";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect(
  "public_read",
  async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    try {
      const res = await fetch(`${engineUrl()}/oracle/readout/${id}`, {
        signal: AbortSignal.timeout(20_000),
        cache: "no-store",
      });
      return NextResponse.json(await res.json(), { status: res.status });
    } catch {
      return NextResponse.json({ error: "readout unavailable" }, { status: 503 });
    }
  },
);
