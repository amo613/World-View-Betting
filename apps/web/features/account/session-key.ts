// The browser session key (spec 0016 child 0016-session-keys, ported from TikTok
// Battle Bet lib/session-key.ts): a keypair generated in the browser, registered on
// chain as allowed to buy and sell for the owner, that signs trades locally with no
// wallet popup. Plain text in localStorage is enough on devnet (play money, and the
// engineer chose no spend cap). Pre mainnet upgrade: a non extractable WebCrypto key
// in IndexedDB, or a passkey bound session (umbrella follow up).
import { Keypair, Transaction } from "@solana/web3.js";

export const SESSION_TTL_S = 24 * 3600;
export const SESSION_MAX_TTL_S = 7 * 24 * 3600; // the program's MAX_SESSION_SECONDS
/** SOL moved to the session key on create: the key pays trade fees and position rent
 * (about seven new positions at the current rent, AC-12a). */
export const SESSION_FUND_LAMPORTS = 20_000_000;
/** Under this the UI shows the top up notice and trades fall back to the wallet. */
export const SESSION_LOW_SOL_LAMPORTS = 5_000_000;
/** The on chain cap: i64::MAX, the "no cap" sentinel (AC-11a). */
export const NO_SPEND_CAP = 9_223_372_036_854_775_807n;

export interface StoredSession {
  secretKey: string; // base64, 64 bytes
  sessionPubkey: string;
  expiresTs: number; // unix seconds
}
export interface LocalSession {
  keypair: Keypair;
  sessionPubkey: string;
  expiresTs: number;
}

export const storageKey = (address: string) => `gev.session.${address}`;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const store = (s?: StorageLike): StorageLike | null => {
  if (s) return s;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Generate and store a new key that expires in `ttlS` (clamped to the program's 7 days); replaces any existing one. */
export function createSessionKey(
  address: string,
  ttlS = SESSION_TTL_S,
  nowS = Math.floor(Date.now() / 1000),
  s?: StorageLike,
): LocalSession {
  const keypair = Keypair.generate();
  const expiresTs = nowS + Math.min(Math.max(ttlS, 60), SESSION_MAX_TTL_S);
  const sessionPubkey = keypair.publicKey.toBase58();
  try {
    store(s)?.setItem(
      storageKey(address),
      JSON.stringify({
        secretKey: toB64(keypair.secretKey),
        sessionPubkey,
        expiresTs,
      } satisfies StoredSession),
    );
  } catch {
    /* blocked storage: the session still works for this page load */
  }
  return { keypair, sessionPubkey, expiresTs };
}

/** Put a known session back (used when a replacement approval fails). */
export function storeSessionKey(address: string, local: LocalSession, s?: StorageLike): void {
  try {
    store(s)?.setItem(
      storageKey(address),
      JSON.stringify({
        secretKey: toB64(local.keypair.secretKey),
        sessionPubkey: local.sessionPubkey,
        expiresTs: local.expiresTs,
      } satisfies StoredSession),
    );
  } catch {
    /* ignore */
  }
}

/** The stored key when it is valid, else null (a missing, broken or expired entry is dropped). */
export function loadSessionKey(
  address: string,
  nowS = Math.floor(Date.now() / 1000),
  s?: StorageLike,
): LocalSession | null {
  const st = store(s);
  let raw: string | null = null;
  try {
    raw = st?.getItem(storageKey(address)) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredSession;
    if (typeof parsed.expiresTs !== "number" || parsed.expiresTs <= nowS) {
      st?.removeItem(storageKey(address));
      return null;
    }
    const keypair = Keypair.fromSecretKey(fromB64(parsed.secretKey));
    return { keypair, sessionPubkey: keypair.publicKey.toBase58(), expiresTs: parsed.expiresTs };
  } catch {
    try {
      st?.removeItem(storageKey(address));
    } catch {
      /* ignore */
    }
    return null;
  }
}

export function clearSessionKey(address: string, s?: StorageLike): void {
  try {
    store(s)?.removeItem(storageKey(address));
  } catch {
    /* ignore */
  }
}

const toBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return btoa(out);
};

/** Add the local signatures to a server built transaction (base64 in, base64 out).
 * Other required signatures (the owner's, added by the wallet) are left untouched,
 * so a session trade needs no wallet call at all and a create or revoke can carry
 * the previous key's co signature before the wallet signs. */
export function signLocally(txBase64: string, keypairs: Keypair[]): string {
  const tx = Transaction.from(toBytes(txBase64));
  tx.partialSign(...keypairs);
  return toBase64(
    new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false })),
  );
}

/** Which signer a transaction still needs after the local keys signed: "none" when
 * the local keys cover every required signature (no wallet popup). */
export function remainingSigner(txBase64: string): "wallet" | "none" {
  const tx = Transaction.from(toBytes(txBase64));
  return tx.signatures.some((s) => s.signature === null) ? "wallet" : "none";
}
