// The edge secret (spec 0020, cross child contract 3), safe for the Edge runtime
// (no node:crypto): the accepted secrets, a constant time compare, and whether a
// request came through our NGINX edge.

/** The accepted secrets: `EDGE_SECRET` may list `current,next` during a rotation. */
export function edgeSecrets(env: string | undefined = process.env.EDGE_SECRET): string[] {
  return (env ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Equal strings in time that depends only on the length of `b`. */
export function constantEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Whether `X-Edge-Auth` carries one of the accepted secrets. */
export function fromEdge(headers: Headers, secrets: string[] = edgeSecrets()): boolean {
  const got = headers.get("x-edge-auth");
  if (!got || secrets.length === 0) return false;
  let ok = false;
  for (const s of secrets) ok = constantEqual(got, s) || ok;
  return ok;
}

/** `REQUIRE_EDGE=1`: requests that did not pass the edge are refused (AC-2). */
export const edgeRequired = (): boolean => process.env.REQUIRE_EDGE === "1";

export type EdgeGate = { kind: "pass" } | { kind: "refuse" } | { kind: "redirect"; to: string };

/** What the web does with a request under `REQUIRE_EDGE` (spec 0020 AC-2, AC-24):
 * pass it when it came through the edge (or for the health check), refuse the API
 * with 403, and send pages on the old domain to the same path on the edge. */
export function edgeGate(
  pathname: string,
  search: string,
  headers: Headers,
  env: { required: boolean; publicUrl: string | undefined; secrets: string[] },
): EdgeGate {
  if (!env.required || pathname === "/api/health" || fromEdge(headers, env.secrets))
    return { kind: "pass" };
  if (pathname.startsWith("/api/") || !env.publicUrl) return { kind: "refuse" };
  return { kind: "redirect", to: new URL(`${pathname}${search}`, env.publicUrl).toString() };
}
