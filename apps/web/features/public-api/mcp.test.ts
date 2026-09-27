import { describe, expect, it } from "vitest";
import { handle, type Reads } from "./mcp";
import { marketFilter } from "./shape";

const reads: Reads = {
  markets: async (i) => [{ id: "7", query: i.query }],
  market: async (id) => (id === "7" ? { id: "7" } : null),
  layer: async (layer) => ({ layer, points: [] }),
  country: async (iso) => ({ iso }),
  osintEvents: async (f) => ({ events: [], filter: f }),
};

describe("MCP endpoint (spec 0019 AC-30)", () => {
  it("initializes and lists the tools", async () => {
    const init = (await handle(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      reads,
    )) as {
      result: { capabilities: object; serverInfo: { name: string } };
    };
    expect(init.result.serverInfo.name).toBe("gods-eye-view");
    const list = (await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, reads)) as {
      result: { tools: { name: string }[] };
    };
    expect(list.result.tools.map((t) => t.name)).toEqual([
      "list_markets",
      "get_market",
      "get_layer",
      "get_country_brief",
      "list_osint_events",
    ]);
    expect(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }, reads)).toBeNull();
  });

  it("calls a tool and reports unknown ones", async () => {
    const r = (await handle(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_market", arguments: { id: "7" } },
      },
      reads,
    )) as { result: { content: { text: string }[]; isError: boolean } };
    expect(JSON.parse(r.result.content[0]!.text)).toEqual({ id: "7" });
    expect(r.result.isError).toBe(false);
    const missing = (await handle(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_market", arguments: { id: "9" } },
      },
      reads,
    )) as { result: { isError: boolean } };
    expect(missing.result.isError).toBe(true);
    const bad = (await handle(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "drop_tables" } },
      reads,
    )) as { error: { code: number } };
    expect(bad.error.code).toBe(-32602);
    expect(
      ((await handle({ id: 6, method: "x" }, reads)) as { error: { code: number } }).error.code,
    ).toBe(-32600);
  });

  it("lists OSINT events with a checked filter (spec 0021 AC-16)", async () => {
    const call = (args: Record<string, unknown>) =>
      handle(
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "list_osint_events", arguments: args },
        },
        reads,
      );
    const ok = (await call({ status: "confirmed", country: "ua", limit: 5 })) as {
      result: { content: { text: string }[] };
    };
    const { filter } = JSON.parse(ok.result.content[0]!.text) as {
      filter: { status: string; country: string; limit: number; camp: null };
    };
    expect(filter).toMatchObject({ status: "confirmed", country: "UA", limit: 5, camp: null });
    const bad = (await call({ status: "rumour" })) as { error: { code: number } };
    expect(bad.error.code).toBe(-32602);
  });

  it("reads a loose market filter", () => {
    expect(marketFilter({ query: "Kyiv  grid", status: "any", country: "ua", limit: 500 })).toEqual(
      {
        words: ["kyiv", "grid"],
        status: "any",
        country: "UA",
        limit: 50,
      },
    );
  });
});
