// Privy config from NEXT_PUBLIC_ env (adapted from TikTok-Battle-Bet). The app id
// (and optional client id) are browser-safe — their protection is the Allowed
// Origins in the Privy dashboard (localhost:3003 in dev). The app SECRET stays
// server side and is deliberately never read here. NEXT_PUBLIC_* must be written
// literally so Next inlines the values into the client bundle.
import { z } from "zod";

const schema = z.object({
  appId: z.string().min(1, "NEXT_PUBLIC_PRIVY_APP_ID missing"),
  clientId: z.string().optional(),
  devnetRpcUrl: z.url(),
  devnetWsUrl: z.url(),
});

const origin = typeof window === "undefined" ? null : window.location.origin;

export const privyConfig = schema.parse({
  appId: process.env.NEXT_PUBLIC_PRIVY_APP_ID,
  clientId: process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID || undefined,
  // Only for Privy's own wallet UIs in the browser: our own /api/rpc, which forwards
  // read calls to the server's Helius lane (lib/rpc-proxy.ts). The public devnet RPC
  // throttles and failed Privy's transaction preparation.
  devnetRpcUrl:
    process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL ||
    (origin ? `${origin}/api/rpc` : "https://api.devnet.solana.com"),
  // Subscriptions need a WebSocket, which the proxy does not carry: the public one.
  devnetWsUrl: process.env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL || "wss://api.devnet.solana.com",
});
