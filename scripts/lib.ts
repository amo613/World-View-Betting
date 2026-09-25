// Shared helpers for the devnet scripts: load .env.local, the admin keypair, a
// connection on the Helius write lane, and the program client. Never prints secrets.
import { config as loadDotenv } from "dotenv";
import bs58 from "bs58";
import {
  Connection,
  Keypair,
  Transaction,
  sendAndConfirmTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { createMarketProgram, type MarketProgram } from "../packages/domain/src/program/client";

loadDotenv({ path: ".env.local" });

export function env(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`missing env var ${key}`);
  return v.trim().replace(/^"|"$/g, "");
}

/** Accepts a JSON byte array (solana keypair file inline) or a base58 secret key. */
export function loadKeypair(secret: string): Keypair {
  const s = secret.trim();
  if (s.startsWith("[")) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(s) as number[]));
  return Keypair.fromSecretKey(bs58.decode(s));
}

export function connection(): Connection {
  return new Connection(env("HELIUS_KEEPER_WRITE_RPC_URL"), "confirmed");
}

export function admin(): Keypair {
  return loadKeypair(env("SOLANA_ADMIN_SECRET_KEY"));
}

export function program(conn: Connection, signer: Keypair): MarketProgram {
  return createMarketProgram(conn, signer);
}

/** A load balanced RPC answers "Blockhash not found" or drops a connection now and
 * then; such a send never reached a leader, so it is retried with a fresh blockhash. */
const TRANSIENT =
  /Blockhash not found|fetch failed|ECONNRESET|ETIMEDOUT|429|block height exceeded/i;

export async function sendTx(
  conn: Connection,
  ixs: TransactionInstruction[],
  signers: [Keypair, ...Keypair[]],
): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      const tx = new Transaction().add(...ixs);
      return await sendAndConfirmTransaction(conn, tx, signers, {
        commitment: "confirmed",
        skipPreflight: false,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (attempt >= 4 || !TRANSIENT.test(msg)) throw e;
      await sleep(1_500 * attempt);
    }
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
