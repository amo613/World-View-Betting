// Send a client signed transaction, confirm by polling, then mirror it ("whoever
// sends, writes", spec 0016). The execute route and scripts/e2e.ts both call this,
// so the acceptance run sends exactly the way the app does. A program failure
// (simulation or on chain) comes back with the IDL code and text
// (lib/program-error.ts); anything else carries the transport's own message.
import { confirmByPolling, getDevnetConnection } from "@/lib/solana";
import { recordFromChain } from "@/lib/chain-ingest";
import { programFailureOf } from "@/lib/program-error";
import { syncMarketAccount } from "@/lib/market-sync";
import { getDb } from "@/lib/db";
import { disputeReasonHash, disputeReasonText } from "@/lib/tx";
import { sql } from "drizzle-orm";

/** The reason text of the dispute this transaction made, only when its sha256 is
 * the one the chain recorded (the text can never differ from what was signed). */
async function storeDisputeReason(txSig: string, reason: string): Promise<void> {
  const hash = disputeReasonHash(reason).toString("hex");
  await getDb().execute(sql`
    update market_disputes set reason = ${disputeReasonText(reason)}
    where tx_sig = ${txSig} and reason_sha256 = ${hash}`);
}

export interface SignedTx {
  signedTransaction: string;
  lastValidBlockHeight: number;
  /** The market a trade touches: a first trade can create its minimal row, and its pool is synced after. */
  marketId?: string;
  /** The session key that signed a trade (spec 0016 AC-13): its spend row is bumped in the same request. */
  sessionPubkey?: string;
  /** A dispute's reason text (spec 0017 AC-14): stored with the mirrored dispute when its hash matches. */
  disputeReason?: string;
}

export type Executed =
  | { ok: true; signature: string; mirrored: boolean; events: string[] }
  | { ok: false; httpStatus: 409 | 502; error: string; code?: string };

export async function executeSigned(t: SignedTx): Promise<Executed> {
  const connection = getDevnetConnection();
  let signature: string;
  try {
    signature = await connection.sendRawTransaction(Buffer.from(t.signedTransaction, "base64"), {
      skipPreflight: false,
      maxRetries: 3,
    });
    await confirmByPolling(connection, signature, t.lastValidBlockHeight);
  } catch (err) {
    // Logged here as well as returned: the trader sees one sentence, the logs keep why.
    const failure = programFailureOf(err);
    if (failure) {
      console.warn(`[execute] refused by the program (409): ${failure.code} ${failure.message}`);
      return { ok: false, httpStatus: 409, error: failure.message, code: failure.code };
    }
    const error = err instanceof Error ? err.message : "Transaction failed";
    console.error(`[execute] send or confirm failed (502): ${error}`);
    return { ok: false, httpStatus: 502, error };
  }
  const mirror = await recordFromChain(connection, signature, {
    marketId: t.marketId,
    sessionPubkey: t.sessionPubkey,
  });
  if (t.disputeReason !== undefined && mirror.events.includes("proposalDisputed"))
    await storeDisputeReason(signature, t.disputeReason).catch((e) =>
      console.warn("[execute] dispute reason not stored:", e instanceof Error ? e.message : e),
    );
  // The market's fresh pool and depth, so the next quote starts from the post trade state.
  if (t.marketId)
    await syncMarketAccount(t.marketId).catch((e) =>
      console.warn("[execute] market sync failed:", e instanceof Error ? e.message : e),
    );
  return { ok: true, signature, mirrored: mirror.mirrored, events: mirror.events };
}
