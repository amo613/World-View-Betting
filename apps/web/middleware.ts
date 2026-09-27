// Security headers (spec 0016 UI direction child, AC-18 checklist): the session
// key lives in the browser, so every page carries a strict Content-Security-Policy
// with a per request nonce (no inline scripts; Next attaches the nonce to its own
// bootstrap scripts when it sees the header), `script-src` limited to self and the
// Privy origins, `img-src` to https (the camera catalog spans many public
// providers, all client direct) plus the tile host, `connect-src` to self, the tile
// host, Privy and the realtime socket. The policy is enforced in production; in
// development it is report only, because Next's dev runtime needs eval for HMR.
// Origins follow Privy's CSP guidance (docs.privy.io/security/implementation-guide/content-security-policy).
import { NextResponse, type NextRequest } from "next/server";
import { edgeGate, edgeRequired, edgeSecrets } from "@/features/protection/edge";

const TILES = "https://tiles.openfreemap.org";
const PRIVY_FRAME =
  "https://auth.privy.io https://verify.walletconnect.com https://verify.walletconnect.org https://challenges.cloudflare.com";
const PRIVY_CONNECT =
  "https://auth.privy.io https://api.privy.io https://*.rpc.privy.systems wss://relay.walletconnect.com wss://relay.walletconnect.org wss://www.walletlink.org https://explorer-api.walletconnect.com https://pulse.walletconnect.org";

function policy(nonce: string, dev: boolean, embed: boolean, host: string): string {
  const realtime = process.env.NEXT_PUBLIC_REALTIME_WS_URL ?? "";
  const rpc = process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL ?? "";
  const rpcWs = rpc.replace(/^http/, "ws");
  const script = dev
    ? `'self' 'unsafe-eval' 'unsafe-inline' https://challenges.cloudflare.com`
    : `'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com`;
  return [
    "default-src 'self'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' https: data: blob:`,
    // The same origin socket through the edge (spec 0020 AC-4) next to the configured one.
    `connect-src 'self' wss://${host} ${TILES} ${PRIVY_CONNECT} ${realtime} ${rpc} ${rpcWs} https://api.devnet.solana.com wss://api.devnet.solana.com`
      .replace(/\s+/g, " ")
      .trim(),
    `frame-src ${PRIVY_FRAME}`,
    `child-src ${PRIVY_FRAME} blob:`,
    "worker-src 'self' blob:",
    "media-src 'self' https: blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Only the embed widget (spec 0019 AC-30) may be framed by other sites.
    embed ? "frame-ancestors *" : "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

/** Not a page: API routes and static files carry no scripts and need no CSP. */
const NOT_A_PAGE = /^\/(api|_next\/static|_next\/image|vendor|map|favicon\.ico)(\/|$)/;

export function middleware(request: NextRequest) {
  // Only traffic through the NGINX edge is served when REQUIRE_EDGE=1 (spec 0020 AC-2).
  const gate = edgeGate(request.nextUrl.pathname, request.nextUrl.search, request.headers, {
    required: edgeRequired(),
    publicUrl: process.env.EDGE_PUBLIC_URL,
    secrets: edgeSecrets(),
  });
  if (gate.kind === "refuse") return NextResponse.json({ error: "edge_required" }, { status: 403 });
  if (gate.kind === "redirect") return NextResponse.redirect(gate.to, 308);
  const prefetch =
    request.headers.has("next-router-prefetch") || request.headers.get("purpose") === "prefetch";
  if (NOT_A_PAGE.test(request.nextUrl.pathname) || prefetch) return NextResponse.next();

  const nonce = btoa(
    crypto.getRandomValues(new Uint8Array(16)).reduce((s, b) => s + String.fromCharCode(b), ""),
  );
  const dev = process.env.NODE_ENV !== "production";
  const embed = request.nextUrl.pathname.startsWith("/embed/");
  const csp = policy(nonce, dev, embed, request.headers.get("host") ?? request.nextUrl.host);

  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set(dev ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy", csp);
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (!embed) res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self), payment=()");
  return res;
}

export const config = {
  // Every path: the edge requirement covers the API and static files too; the CSP
  // is added to pages only (above).
  matcher: ["/:path*"],
};
