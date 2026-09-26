// The public API's response helpers (spec 0019 AC-30): open to every origin, rate
// limited per IP, errors as JSON.
import { NextResponse } from "next/server";
import { allow, ipOf, RATE_PER_MINUTE } from "./reads";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, mcp-protocol-version",
};

export const preflight = () => new NextResponse(null, { status: 204, headers: CORS });

export function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store" } });
}

/** Run a read under the rate limit; a failed read is a 503, never a crash. */
export async function limited(req: Request, read: () => Promise<Response>): Promise<Response> {
  if (!(await allow(ipOf(req))))
    return json({ error: `rate limit: ${RATE_PER_MINUTE} requests a minute` }, 429);
  try {
    return await read();
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}

/** The site's origin as the caller reached it. */
export function originOf(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") ?? url.host;
  const proto = req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto}://${host}`;
}
