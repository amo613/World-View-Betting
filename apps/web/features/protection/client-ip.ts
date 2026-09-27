// The client address of a request (spec 0020, cross child contract 1): the edge's
// `X-Real-IP` when the request carries the edge secret; without an edge (local
// development), the last `X-Forwarded-For` value, else loopback.
import { fromEdge } from "./edge";

export function clientIp(headers: Headers, secrets?: string[]): string {
  if (fromEdge(headers, secrets)) {
    const real = headers.get("x-real-ip")?.trim();
    if (real) return real;
  }
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const last = forwarded.split(",").pop()?.trim();
    if (last) return last;
  }
  return "127.0.0.1";
}
