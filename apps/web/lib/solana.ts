// Server-side Solana connections (Helius lanes) + confirm-by-polling (adapted from
// Solana-Stock-Comparison / TikTok-Battle-Bet: build on the server, sign on the
// client, send on the server). One Connection per lane per process (TikTok Battle
// Bet keeps a singleton too): the blockhash a build fetched is then confirmed and
// sent through the same node, and the Anchor program handle is created once.
import { Connection } from "@solana/web3.js";
import { createMarketProgram, type MarketProgram } from "@gev/domain/client";

const DEVNET = "https://api.devnet.solana.com";

let writeConn: Connection | undefined;
let readConn: Connection | undefined;
let programHandle: MarketProgram | undefined;

/** Write lane: builds (blockhash), sends and confirms transactions. */
export function getDevnetConnection(): Connection {
  return (writeConn ??= new Connection(
    process.env.HELIUS_KEEPER_WRITE_RPC_URL || process.env.SOLANA_RPC_URL || DEVNET,
    "confirmed",
  ));
}

/** The read lane's URL (it carries the Helius key: server side only). */
export function readRpcUrl(): string {
  return (
    process.env.HELIUS_KEEPER_READ_RPC_URL ||
    process.env.HELIUS_KEEPER_WRITE_RPC_URL ||
    process.env.SOLANA_RPC_URL ||
    DEVNET
  );
}

/** Read lane: account reads (vault, session, balances). */
export function getReadConnection(): Connection {
  return (readConn ??= new Connection(readRpcUrl(), "confirmed"));
}

/** The Anchor program handle on the read lane, for account fetches and instruction building. */
export function getProgram(): MarketProgram {
  return (programHandle ??= createMarketProgram(getReadConnection()));
}

// 800 ms between status polls; the block height only every third round, because
// it is a second RPC call per round and the blockhash outlives many rounds.
const POLL_MS = 800;
const HEIGHT_EVERY = 3;

/** Poll for confirmation until the signature is confirmed or the blockhash expires. */
export async function confirmByPolling(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number,
  timeoutMs = 60_000,
): Promise<void> {
  const started = Date.now();
  for (let i = 0; ; i++) {
    const status = await connection.getSignatureStatus(signature, {
      searchTransactionHistory: false,
    });
    const s = status.value;
    if (s?.err) throw new Error(`transaction failed: ${JSON.stringify(s.err)}`);
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return;
    if (Date.now() - started > timeoutMs)
      throw new Error(`Transaction not confirmed within ${timeoutMs / 1000} s`);
    if (i % HEIGHT_EVERY === HEIGHT_EVERY - 1) {
      const height = await connection.getBlockHeight("confirmed");
      if (height > lastValidBlockHeight) {
        // It may have landed in the last valid blocks after the status read above:
        // look once more before calling it expired (a resend would trade twice).
        const last = (
          await connection.getSignatureStatus(signature, { searchTransactionHistory: true })
        ).value;
        if (last?.err) throw new Error(`transaction failed: ${JSON.stringify(last.err)}`);
        if (last?.confirmationStatus === "confirmed" || last?.confirmationStatus === "finalized")
          return;
        throw new Error("Blockhash expired before the transaction confirmed");
      }
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
