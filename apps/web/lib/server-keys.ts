// Server-only key loading. The admin (mint authority) key stays in the engine
// environment and only ever signs the faucet mint on the server — never sent to a
// client. Accepts a JSON byte array or base58, matching scripts/lib.ts.
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

export function loadAdminKeypair(): Keypair {
  const raw = process.env.SOLANA_ADMIN_SECRET_KEY;
  if (!raw) throw new Error("missing env SOLANA_ADMIN_SECRET_KEY");
  const s = raw.trim();
  const bytes = s.startsWith("[") ? Uint8Array.from(JSON.parse(s) as number[]) : bs58.decode(s);
  return Keypair.fromSecretKey(bytes);
}
