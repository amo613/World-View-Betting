// Startup check (AGENTS.md: validate every required env var at startup and fail
// fast): the server refuses to start without what every trade, faucet grant and
// read needs, instead of failing a user's first transaction with "missing env".
import { resolveDatabaseUrl } from "@gev/db";

const REQUIRED = [
  "TESTUSDC_MINT",
  "SOLANA_ADMIN_PUBKEY",
  "SOLANA_ADMIN_SECRET_KEY",
  "NEXT_PUBLIC_PRIVY_APP_ID",
  // Signs socket tickets (spec 0020 AC-21).
  "SOCKET_TICKET_SECRET",
] as const;

export function checkEnvironment(): void {
  const missing: string[] = REQUIRED.filter((name) => !process.env[name]?.trim());
  if (!process.env.HELIUS_KEEPER_WRITE_RPC_URL?.trim() && !process.env.SOLANA_RPC_URL?.trim()) {
    missing.push("HELIUS_KEEPER_WRITE_RPC_URL or SOLANA_RPC_URL");
  }
  try {
    resolveDatabaseUrl();
  } catch (e) {
    missing.push(e instanceof Error ? e.message : "DATABASE_URL");
  }
  if (missing.length > 0) throw new Error(`Missing required environment: ${missing.join("; ")}`);
}
