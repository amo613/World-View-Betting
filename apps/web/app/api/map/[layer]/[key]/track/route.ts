// GET /api/map/[layer]/[key]/track?minutes=30: the last positions of one moving
// feature (spec 0016 click model child: the card's "track" toggle), oldest first,
// from the engine's Redis track list (features/map/track.ts); Postgres keeps no
// position history. 404 when nothing is stored, 503 when Redis is down.
import { NextResponse, type NextRequest } from "next/server";
import { layerById, type LayerId } from "@/features/map/registry";
import { parseTrack, trackKey, TRAIL_MINUTES } from "@/features/map/track";
import { readyRedis } from "@/lib/redis";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect(
  "map",
  async (req: NextRequest, { params }: { params: Promise<{ layer: string; key: string }> }) => {
    const { layer, key } = await params;
    const config = layerById(layer as LayerId);
    if (!config || !key) return NextResponse.json({ error: "unknown layer" }, { status: 404 });
    const minutes = Math.min(
      TRAIL_MINUTES,
      Math.max(1, Number(req.nextUrl.searchParams.get("minutes") ?? String(TRAIL_MINUTES))),
    );
    const redis = await readyRedis();
    if (!redis) {
      return NextResponse.json({ error: "track store unavailable" }, { status: 503 });
    }
    let raw: string[];
    try {
      raw = await redis.lrange(trackKey(config.id, decodeURIComponent(key)), 0, -1);
    } catch {
      return NextResponse.json({ error: "track store unavailable" }, { status: 503 });
    }
    const points = parseTrack(raw, Math.floor(Date.now() / 1000) - minutes * 60);
    if (points.length === 0)
      return NextResponse.json({ error: "no track stored" }, { status: 404 });
    return NextResponse.json({ layer: config.id, key, points });
  },
);
