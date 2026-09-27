// The public global activity ticker (spec 0013 AC-7): new markets and large
// trades, visible without a login. A restrained, distinct surface from the
// news ticker (components/hud/NewsTicker.tsx), never merged into it.
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { globalTickerItems } from "@/features/chat/db";
import { sampleTicker } from "@/features/chat/sample";
import { protect } from "@/features/protection/protect";

export const GET = protect("public_read", async () => {
  try {
    const items = await globalTickerItems(getDb());
    return NextResponse.json({ items, source: "db" });
  } catch (err) {
    console.error("chat/feed/global: falling back to sample data", err);
    return NextResponse.json({ items: sampleTicker(), source: "sample" });
  }
});
