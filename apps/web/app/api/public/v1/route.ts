// GET /api/public/v1: the public read API's index (spec 0019 AC-30).
import { json, preflight } from "@/features/public-api/respond";
import { RATE_PER_MINUTE } from "@/features/public-api/reads";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export const GET = protect("public_api", () => {
  return json({
    name: "God's Eye View public API",
    version: "v1",
    rate_limit: `${RATE_PER_MINUTE} requests a minute per IP`,
    endpoints: {
      "GET /api/public/v1/markets?query=&status=open|resolved|voided|any&country=&limit=":
        "markets with their chances, pool, times and place",
      "GET /api/public/v1/markets/{id}": "one market",
      "GET /api/public/v1/layers/{layer}?bbox=w,s,e,n&limit=": "a map layer's current points",
      "GET /api/public/v1/countries/{iso}": "a country's brief",
      "GET /api/public/v1/osint/events?category=&camp=&status=&minScore=&minImportance=&country=&sinceHours=&limit=&before=":
        "events from public Telegram channels with their status, score and source links",
      "POST /api/mcp": "the same reads as MCP tools (JSON-RPC 2.0)",
      "GET /embed/market/{id}": "an embeddable market card",
    },
    terms: "Devnet test data. Each layer names its source; follow each source's terms.",
  });
});
