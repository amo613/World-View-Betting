// Read a wallet's on-chain balances (spec 0004): native SOL (to pay fees) and its
// TestUSDC balance (the betting currency). Solana is the source of truth; the
// account page shows these and offers the faucet when they run low.
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getReadConnection } from "./solana";

export interface AccountBalances {
  address: string;
  solLamports: string;
  usdcE6: string;
}

export async function readBalances(wallet: string): Promise<AccountBalances> {
  const conn = getReadConnection();
  const owner = new PublicKey(wallet);
  const mint = new PublicKey(process.env.TESTUSDC_MINT ?? "");
  const ata = getAssociatedTokenAddressSync(mint, owner, true);
  const [sol, usdcE6] = await Promise.all([
    conn.getBalance(owner).catch(() => 0),
    conn
      .getTokenAccountBalance(ata)
      .then((r) => r.value.amount)
      .catch(() => "0"), // no ATA yet == zero balance
  ]);
  return { address: wallet, solLamports: sol.toString(), usdcE6 };
}
