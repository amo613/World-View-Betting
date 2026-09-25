// The browser's Solana RPC (Privy's wallet screens read balances and fees through it)
// goes through our own origin: the public devnet endpoint throttles and fails in the
// browser ("Failed to prepare transaction: TypeError: Failed to fetch"), and the
// Helius URL carries its key, so it must stay on the server. Only read methods pass;
// transactions are sent by the server's own path (lib/execute.ts). Pure, no I/O.

/** The read methods a wallet screen needs. */
export const READ_METHODS = new Set([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getEpochInfo",
  "getFeeForMessage",
  "getGenesisHash",
  "getHealth",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts",
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSlot",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getTokenSupply",
  "getVersion",
  "isBlockhashValid",
  "simulateTransaction",
]);

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_BATCH = 10;

export type ProxyCheck =
  { ok: true; body: string } | { ok: false; status: 400 | 403 | 413; error: string };

/** Accept one JSON-RPC request, or a batch of up to 10, of read methods only. */
export function checkRpcRequest(raw: string): ProxyCheck {
  if (raw.length > MAX_BODY_BYTES) return { ok: false, status: 413, error: "request too large" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, error: "not JSON" };
  }
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  if (calls.length === 0 || calls.length > MAX_BATCH)
    return { ok: false, status: 400, error: `1 to ${MAX_BATCH} calls` };
  for (const c of calls) {
    const method =
      typeof c === "object" && c !== null ? (c as { method?: unknown }).method : undefined;
    if (typeof method !== "string") return { ok: false, status: 400, error: "not a JSON-RPC call" };
    if (!READ_METHODS.has(method))
      return { ok: false, status: 403, error: `method ${method} is not allowed` };
  }
  return { ok: true, body: raw };
}
