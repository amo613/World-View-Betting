// One sentence per transaction failure for the UI (TikTok Battle Bet parity,
// features/trade/execute.ts there). A program failure arrives from the server as
// `{ error, code }` (lib/program-error.ts) and the sentence is chosen by code;
// the few non program cases (blockhash, confirmation) match the server's own
// messages, never a raw RPC dump.

/** An API route error: `code` is the program error name from the IDL, or a route code. */
export class TxError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

/** The build route's chain quote came back below the accepted minimum: nothing was
 * signed; the ticket shows the new number and the trader confirms it (TTB parity). */
export class QuoteChangedError extends Error {
  constructor(readonly outE6: bigint) {
    super("Price moved");
  }
}

const SENTENCES: Record<string, string> = {
  Paused: "Trading is paused by the operator. Try again later.",
  NotTradable: "Trading is halted or closed on this market.",
  MarketFinalized: "This market is already settled.",
  MarketNotFinalized: "This market is not settled yet.",
  TradeTooSmall: "Below the minimum of 0.01 tUSDC for this trade.",
  QCap: "Too large for this pool. Try a smaller amount.",
  ProceedsBelowMinimum: "The price moved past your tolerance. Try again to confirm the new quote.",
  SharesBelowMinimum: "The price moved past your tolerance. Try again to confirm the new quote.",
  InsufficientShares: "You hold fewer shares than that.",
  ReserveLow: "The platform reserve cannot fund this right now. Try again later.",
  SessionExpired: "Your trading session expired. Start a new one on the account tab.",
  SessionMismatch:
    "This trading session does not belong to your wallet. End it and start a new one.",
  SessionSpendExceeded: "This trading session's spend cap is used up. Start a new session.",
  AccountNotInitialized:
    "That account does not exist on chain any more (the session was already ended, or the position was paid out).",
  DisputeStakeTooLow: "Disputing needs at least 1 tUSDC at stake in this market.",
  ChallengeClosed: "The challenge window has closed.",
  ProposalState: "This proposal can no longer be disputed.",
  TokenInsufficientFunds: "Not enough tUSDC in your wallet. Use the faucet on the account tab.",
  InsufficientSol:
    "The fee payer has no SOL for the network fee. Use the faucet, or end and restart your trading session so the key gets funded.",
};

/** The sentence for the UI: program errors by code; the rest by the server's message. */
export function explainTxError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const code = err instanceof TxError ? err.code : null;
  if (code && SENTENCES[code]) return SENTENCES[code]!;
  if (/Blockhash not found|Blockhash expired/i.test(message))
    return "The transaction expired before it was sent (the approval took too long). Nothing was executed, try again.";
  if (/not confirmed within/i.test(message))
    return "Confirmation is taking too long. The transaction may still land; check your position before retrying.";
  if (/User rejected|rejected the request|cancel/i.test(message))
    return "You cancelled the approval.";
  return code ? `${message}.` : message;
}
