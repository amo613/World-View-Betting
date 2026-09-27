// Resolve a station to play (spec 0014 AC-6, AC-7): the real Radio Browser
// flow calls `/json/url/{uuid}` (both registers the play and returns the
// fresh stream url); this resolves against our cached catalog and re-checks
// https, since the browser plays the returned url client direct — we never
// proxy the audio. Public, no auth.
import { NextResponse } from "next/server";
import { resolvePlay } from "@/features/radio/catalog";
import { protect } from "@/features/protection/protect";

export const POST = protect(
  "proxy_radio",
  async (_req: Request, { params }: { params: Promise<{ stationuuid: string }> }) => {
    const { stationuuid } = await params;
    try {
      const station = await resolvePlay(stationuuid);
      if (!station)
        return NextResponse.json({ error: "unknown or unplayable station" }, { status: 404 });
      return NextResponse.json({ uuid: station.uuid, url: station.url, name: station.name });
    } catch (err) {
      console.error(`radio/play/${stationuuid} failed`, err);
      return NextResponse.json({ error: "could not resolve station" }, { status: 502 });
    }
  },
);
