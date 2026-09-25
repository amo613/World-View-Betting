// The trading session rule (pure, unit tested): a session is usable for popup
// free trades only when the browser holds the key AND the chain holds the
// matching session PDA, unexpired, with SOL for fees. TikTok Battle Bet parity:
// the chain is the only truth for the session; a local key without its on chain
// account is dead weight and gets cleared, never trusted.
export const SESSION_LOW_SOL_LAMPORTS = 5_000_000n;

export type SessionStatus = "none" | "active" | "expired" | "low_sol" | "orphan";

export interface SessionInputs {
  /** The key this browser holds, if any. */
  local: { sessionPubkey: string; expiresTs: number } | null;
  /** The session PDA the chain holds for that key, if any (null = not on chain). */
  chain: { sessionPubkey: string; expiresTs: number; solLamports: bigint } | null;
  nowS: number;
}

export interface SessionVerdict {
  status: SessionStatus;
  usable: boolean;
  /** Why the wallet will ask instead, else null. */
  fallbackReason: string | null;
  /** True when the local key should be dropped: nothing on chain backs it. */
  dropLocal: boolean;
}

export function sessionVerdict({ local, chain, nowS }: SessionInputs): SessionVerdict {
  if (!local) return { status: "none", usable: false, fallbackReason: null, dropLocal: false };
  if (local.expiresTs <= nowS)
    return {
      status: "expired",
      usable: false,
      fallbackReason: "your trading session expired",
      dropLocal: true,
    };
  if (!chain || chain.sessionPubkey !== local.sessionPubkey) {
    return {
      status: "orphan",
      usable: false,
      fallbackReason: "this browser's session key is not on chain (start a new session)",
      dropLocal: true,
    };
  }
  if (chain.expiresTs <= nowS)
    return {
      status: "expired",
      usable: false,
      fallbackReason: "your trading session expired",
      dropLocal: true,
    };
  if (chain.solLamports < SESSION_LOW_SOL_LAMPORTS) {
    return {
      status: "low_sol",
      usable: false,
      fallbackReason: "the session key is low on SOL; start a new session to top it up",
      dropLocal: false,
    };
  }
  return { status: "active", usable: true, fallbackReason: null, dropLocal: false };
}
