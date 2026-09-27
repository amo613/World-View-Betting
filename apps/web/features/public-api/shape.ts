// The public API's shapes (spec 0019 AC-30), pure: a market as plain JSON (chances
// in percent, amounts in tUSDC), and the MCP tool catalog. The same reads serve
// /api/public/v1, the MCP endpoint and the embed widget.
import { MARKET_STATUS, RESOLUTION_MODE, fromE6 } from "@gev/domain/program";
import { pricesOf } from "@/features/markets/list";
import type { MarketView } from "@/features/trade/types";
import { OSINT_CATEGORIES, OSINT_STATUSES } from "@/features/osint/types";

export interface PublicMarket {
  id: string;
  question: string;
  status: "open" | "suspended" | "closed" | "resolved" | "voided";
  resolution: "data" | "optimistic";
  outcomes: { label: string; chance: number }[];
  pool: number;
  volume24h: number;
  tradingClosesAt: number;
  resolveAt: number;
  place: { latitude: number; longitude: number } | null;
  category: string | null;
  country: string | null;
  winner: string | null;
  url: string;
}

const STATUS: Record<number, PublicMarket["status"]> = {
  [MARKET_STATUS.OPEN]: "open",
  [MARKET_STATUS.RESOLVED]: "resolved",
  [MARKET_STATUS.VOID]: "voided",
};

export function toPublic(m: MarketView, origin: string): PublicMarket {
  const prices = pricesOf(m);
  return {
    id: m.marketId,
    question: m.title,
    status: STATUS[m.status] ?? (m.holdKind ? "suspended" : "closed"),
    resolution: m.resolutionMode === RESOLUTION_MODE.optimistic ? "optimistic" : "data",
    outcomes: m.outcomeLabels.map((label, i) => ({
      label,
      chance: Math.round((prices[i] ?? 0) / 10) / 10,
    })),
    pool: fromE6(m.poolAmount + m.bonusAmount),
    volume24h: m.info ? fromE6(m.info.volume24h) : 0,
    tradingClosesAt: m.tradingClosesAt,
    resolveAt: m.resolveAt,
    place:
      typeof m.latitude === "number" && typeof m.longitude === "number"
        ? { latitude: m.latitude, longitude: m.longitude }
        : null,
    category: m.info?.category ?? null,
    country: m.info?.country ?? null,
    winner:
      m.status === MARKET_STATUS.RESOLVED && m.winningOutcome !== undefined
        ? (m.outcomeLabels[m.winningOutcome] ?? null)
        : null,
    url: `${origin}/?market=${m.marketId}`,
  };
}

/** The MCP tools: the public reads, as JSON Schema inputs. */
export const MCP_TOOLS = [
  {
    name: "list_markets",
    description:
      "List prediction markets on world events: question, chances, pool, closing time and place. Filter by words, status or country.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words that must appear in the question" },
        status: { type: "string", enum: ["open", "resolved", "voided", "any"] },
        country: { type: "string", description: "ISO 3166 alpha-2 code" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: "get_market",
    description: "One market by id: its outcomes with chances, pool, times, place and result.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "get_layer",
    description:
      "The current points of a map layer (quakes, conflict, fires, disasters, cyclones, flights, ships, news, outbreaks, sanctions, ground_stops, gps_jam, power_prices, launches, osint, aurora), optionally inside a bounding box.",
    inputSchema: {
      type: "object",
      properties: {
        layer: { type: "string" },
        bbox: {
          type: "array",
          items: { type: "number" },
          minItems: 4,
          maxItems: 4,
          description: "west, south, east, north",
        },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
      required: ["layer"],
    },
  },
  {
    name: "get_country_brief",
    description:
      "A country's brief: instability index with its band and parts, hazards, security, economy and latest news.",
    inputSchema: {
      type: "object",
      properties: { iso: { type: "string", description: "ISO 3166 alpha-2 code" } },
      required: ["iso"],
    },
  },
  {
    name: "list_osint_events",
    description:
      "Events reported by public Telegram channels, newest activity first: English and German title and summary, status (claim, confirmed, contradicted), disputed, score, importance, camps, place and up to 5 source links. Partisan sources; only confirmed events are corroborated.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: OSINT_CATEGORIES },
        status: { type: "string", enum: OSINT_STATUSES },
        country: { type: "string", description: "ISO 3166 alpha-2 code" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
  },
] as const;

/** A market list filter from loose input (the public route's query and the MCP tool). */
export function marketFilter(input: Record<string, unknown>): {
  words: string[];
  status: "open" | "resolved" | "voided" | "any";
  country: string | null;
  limit: number;
} {
  const words =
    typeof input.query === "string"
      ? input.query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)
      : [];
  const status =
    input.status === "resolved" || input.status === "voided" || input.status === "any"
      ? input.status
      : "open";
  const country =
    typeof input.country === "string" && /^[A-Za-z]{2}$/.test(input.country)
      ? input.country.toUpperCase()
      : null;
  const n = Number(input.limit);
  const limit = Number.isInteger(n) && n >= 1 && n <= 100 ? n : 50;
  return { words, status, country, limit };
}

export function matches(p: PublicMarket, f: ReturnType<typeof marketFilter>): boolean {
  if (f.status !== "any" && p.status !== f.status) return false;
  if (f.country && p.country !== f.country) return false;
  const hay = `${p.question} ${p.category ?? ""}`.toLowerCase();
  return f.words.every((w) => hay.includes(w));
}
