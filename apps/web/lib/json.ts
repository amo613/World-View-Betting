// JSON responses, gzipped when the client accepts it. `next start` does not compress
// App Router route handler responses, and a map layer or the market list is highly
// repetitive JSON (about a tenth of the size gzipped: the world news layer drops
// from 1.5 MB to about 150 KB). The gzip runs on the libuv thread pool, never on
// the request loop.
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const gzipAsync = promisify(gzip);

/** Below this a response is sent as is: compressing it would not pay off. */
const MIN_BYTES = 2_048;

export async function jsonResponse(
  req: Request,
  body: unknown,
  init: ResponseInit = {},
): Promise<Response> {
  const text = JSON.stringify(body);
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  headers.append("vary", "accept-encoding");
  if (text.length >= MIN_BYTES && /\bgzip\b/.test(req.headers.get("accept-encoding") ?? "")) {
    headers.set("content-encoding", "gzip");
    return new Response(await gzipAsync(text), { ...init, headers });
  }
  return new Response(text, { ...init, headers });
}
