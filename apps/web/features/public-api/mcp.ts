// The MCP server (spec 0019 AC-30): JSON-RPC 2.0 over one HTTP POST, stateless, the
// public reads as tools. `handle` is the protocol, pure apart from the injected reads.
import { parseEventFilter, type EventFilter } from "@/features/osint/filter";
import { MCP_TOOLS } from "./shape";

export const PROTOCOL_VERSION = "2025-06-18";

export interface Reads {
  markets: (input: Record<string, unknown>) => Promise<unknown>;
  market: (id: string) => Promise<unknown>;
  layer: (layer: string, bbox: number[] | null, limit: number) => Promise<unknown>;
  country: (iso: string) => Promise<unknown>;
  osintEvents: (filter: EventFilter) => Promise<unknown>;
}

type Id = string | number | null;
interface Request {
  jsonrpc?: unknown;
  id?: Id;
  method?: unknown;
  params?: Record<string, unknown>;
}

const reply = (id: Id, result: unknown) => ({ jsonrpc: "2.0", id, result });
const failure = (id: Id, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

/** One JSON-RPC message: its reply, or null for a notification. */
export async function handle(msg: Request, reads: Reads): Promise<object | null> {
  const id = msg.id ?? null;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string")
    return failure(id, -32600, "invalid request");
  if (msg.id === undefined) return null; // a notification (initialized, cancelled)
  switch (msg.method) {
    case "initialize":
      return reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "gods-eye-view", version: "1.0.0" },
        instructions:
          "Read prediction markets on world events and the live map layers behind them. Devnet test data.",
      });
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, { tools: MCP_TOOLS });
    case "tools/call": {
      const name = msg.params?.name;
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      let data: unknown;
      switch (name) {
        case "list_markets":
          data = await reads.markets(args);
          break;
        case "get_market":
          data = typeof args.id === "string" ? await reads.market(args.id) : null;
          break;
        case "get_layer":
          data =
            typeof args.layer === "string"
              ? await reads.layer(
                  args.layer,
                  Array.isArray(args.bbox) ? args.bbox.map(Number) : null,
                  Number(args.limit ?? 100),
                )
              : null;
          break;
        case "get_country_brief":
          data = typeof args.iso === "string" ? await reads.country(args.iso) : null;
          break;
        case "list_osint_events": {
          const f = parseEventFilter({
            category: args.category,
            status: args.status,
            country: args.country,
            limit: args.limit,
          });
          if (!f.ok) return failure(id, -32602, f.error);
          data = await reads.osintEvents(f.value);
          break;
        }
        default:
          return failure(id, -32602, `unknown tool ${String(name)}`);
      }
      return reply(id, {
        content: [{ type: "text", text: JSON.stringify(data ?? { error: "not found" }) }],
        isError: data === null,
      });
    }
    default:
      return failure(id, -32601, `method not found: ${msg.method}`);
  }
}
