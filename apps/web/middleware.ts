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

const TILES = "https://tiles.openfreemap.org";
const PRIVY_FRAME =
  "https://auth.privy.io https://verify.walletconnect.com https://verify.walletconnect.org https://challenges.cloudflare.com";
const PRIVY_CONNECT =
  "https://auth.privy.io https://api.privy.io https://*.rpc.privy.systems wss://relay.walletconnect.com wss://relay.walletconnect.org wss://www.walletlink.org https://explorer-api.walletconnect.com https://pulse.walletconnect.org";

function policy(nonce: string, dev: boolean, embed: boolean): string {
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
    `connect-src 'self' ${TILES} ${PRIVY_CONNECT} ${realtime} ${rpc} ${rpcWs} https://api.devnet.solana.com wss://api.devnet.solana.com`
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

export function middleware(request: NextRequest) {
  const nonce = btoa(
    crypto.getRandomValues(new Uint8Array(16)).reduce((s, b) => s + String.fromCharCode(b), ""),
  );
  const dev = process.env.NODE_ENV !== "production";
  const embed = request.nextUrl.pathname.startsWith("/embed/");
  const csp = policy(nonce, dev, embed);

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
  // Pages only: API routes and static assets carry no scripts.
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|vendor|map|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
