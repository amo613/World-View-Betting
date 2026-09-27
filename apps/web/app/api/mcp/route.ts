// POST /api/mcp: the MCP server (spec 0019 AC-30): JSON-RPC 2.0, stateless, the
// public reads as tools (features/public-api/mcp.ts); a batch is answered as one.
// Rate limited per IP like the public API.
import { json, limited, originOf, preflight } from "@/features/public-api/respond";
import { handle, type Reads } from "@/features/public-api/mcp";
import {
  publicCountry,
  publicLayer,
  publicMarket,
  publicMarkets,
} from "@/features/public-api/reads";
import { listOsintEvents } from "@/features/osint/reads";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export const GET = protect("public_api", () => {
  return json({ error: "POST JSON-RPC 2.0 messages to this endpoint" }, 405);
});

export const POST = protect("public_api", (req: Request) => {
  return limited(req, async () => {
    const origin = originOf(req);
    const reads: Reads = {
      markets: (i) => publicMarkets(i, origin),
      market: (id) => publicMarket(id, origin),
      layer: (l, b, n) => publicLayer(l, b, n),
      country: (iso) => publicCountry(iso),
      osintEvents: (f) => listOsintEvents(f),
    };
    const body: unknown = await req.json().catch(() => null);
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handle(m, reads)))).filter(Boolean);
      return out.length ? json(out) : new Response(null, { status: 202 });
    }
    if (!body || typeof body !== "object")
      return json(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } },
        400,
      );
    const out = await handle(body, reads);
    return out ? json(out) : new Response(null, { status: 202 });
  });
});
