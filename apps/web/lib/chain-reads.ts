// Chain reads for money state (TikTok Battle Bet parity: "balances and claimables
// come ONLY from the chain"): a session key from its PDA plus the key's SOL, and the
// Config's fee rates, so the panel shows what the program holds right now, not a
// snapshot.
import { PublicKey } from "@solana/web3.js";
import { big, configPda, sessionPda } from "@gev/domain/client";
import type { FeeRates } from "@/features/trade/quote";
import { getProgram, getReadConnection } from "./solana";

export interface SessionChain {
  sessionPubkey: string;
  owner: string;
  expiresTs: number;
  maxSpendE6: bigint;
  spentE6: bigint;
  /** The key's own SOL (it pays fees and rent as the trade fee payer). */
  solLamports: bigint;
}

let fee: { rates: FeeRates; at: number } | null = null;
let feeRefresh: Promise<void> | null = null;

/** Config.trading_fee_bps and fee_pool_bps as last read, never waiting on the chain:
 * the page renders with them at once and a read older than a minute is refreshed in
 * the background (an admin change shows within a minute). Before the first read
 * lands they are `fallback`; the build route re-quotes every trade with the chain
 * rates either way. */
export function feeRates(fallback: FeeRates): FeeRates {
  if ((!fee || Date.now() - fee.at > 60_000) && !feeRefresh) {
    feeRefresh = (async () => {
      const info = await getReadConnection().getAccountInfo(configPda(), "confirmed");
      if (!info) throw new Error("program config unreadable");
      const c = getProgram().coder.accounts.decode("config", info.data) as FeeRates;
      fee = { rates: { tradingFeeBps: c.tradingFeeBps, feePoolBps: c.feePoolBps }, at: Date.now() };
    })()
      .catch((e: unknown) =>
        console.warn("[fee] config read failed:", e instanceof Error ? e.message : e),
      )
      .finally(() => {
        feeRefresh = null;
      });
  }
  return fee?.rates ?? fallback;
}

/** Config.dispute_timeout_secs: when an undecided dispute voids by itself (spec 0017 AC-18). */
export async function disputeTimeoutSecs(): Promise<number> {
  const info = await getReadConnection().getAccountInfo(configPda(), "confirmed");
  if (!info) throw new Error("program config unreadable");
  const c = getProgram().coder.accounts.decode("config", info.data) as {
    disputeTimeoutSecs: { toString(): string };
  };
  return Number(big(c.disputeTimeoutSecs));
}

/** The session PDA for (owner, key) plus the key's SOL; null when no such session is on chain. */
export async function fetchSessionChain(
  owner: string,
  sessionKey: string,
): Promise<SessionChain | null> {
  const ownerPk = new PublicKey(owner);
  const keyPk = new PublicKey(sessionKey);
  const [s, lamports] = await Promise.all([
    getProgram().account.session.fetchNullable(sessionPda(ownerPk, keyPk)),
    getReadConnection().getBalance(keyPk, "confirmed"),
  ]);
  if (!s) return null;
  return {
    sessionPubkey: sessionKey,
    owner: s.owner.toBase58(),
    expiresTs: Number(s.expiresTs),
    maxSpendE6: big(s.maxSpendUsd),
    spentE6: big(s.spentUsd),
    solLamports: BigInt(lamports),
  };
}
