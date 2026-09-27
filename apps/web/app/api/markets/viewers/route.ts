// GET /api/markets/viewers: every market's live viewer count from the engine (spec
// 0019 AC-1), for the market cards; the popup gets its own count live over the
// socket. Cached 10 s per process; an unreachable engine answers an empty map.
import { NextResponse } from "next/server";
import { engineUrl } from "@/lib/engine";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

let cache: { at: number; counts: Record<string, number> } | null = null;

export const GET = protect("public_read", async () => {
  if (!cache || Date.now() - cache.at > 10_000) {
    try {
      const res = await fetch(`${engineUrl()}/viewers`, { signal: AbortSignal.timeout(3_000) });
      const counts = res.ok ? ((await res.json()) as Record<string, number>) : {};
      cache = { at: Date.now(), counts };
    } catch {
      cache = { at: Date.now(), counts: cache?.counts ?? {} };
    }
  }
  return NextResponse.json({ counts: cache.counts });
});
