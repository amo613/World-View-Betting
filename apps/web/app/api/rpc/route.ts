// POST /api/rpc: the browser's Solana RPC, forwarded to the server's read lane
// (lib/rpc-proxy.ts says why and which methods pass).
import { NextResponse } from "next/server";
import { checkRpcRequest } from "@/lib/rpc-proxy";
import { readRpcUrl } from "@/lib/solana";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const POST = protect("proxy_rpc", async (request: Request) => {
  const checked = checkRpcRequest(await request.text());
  if (!checked.ok)
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32600, message: checked.error }, id: null },
      { status: checked.status },
    );
  try {
    const upstream = await fetch(readRpcUrl(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: checked.body,
      signal: AbortSignal.timeout(15_000),
    });
    return new NextResponse(await upstream.text(), {
      status: upstream.status,
      headers: { "content-type": "application/json" },
    });
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32603, message: "the RPC did not answer" }, id: null },
      { status: 502 },
    );
  }
});
