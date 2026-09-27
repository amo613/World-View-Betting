"use client";
// The one client auth + transaction flow (spec 0004/0011), TikTok Battle Bet
// parity: the signed in state comes from the SERVER (Privy's cookies, verified in
// app/page.tsx) so the page renders without loading Privy at all; the Privy root
// is loaded on demand for a sign in, a sign out, an OAuth return, a session the
// server could not verify, or a wallet signature (lib/privy-service.ts).
// runTx = build on the server -> sign (local session key for trades, else the
// Privy wallet) -> send on the server; failures become one sentence (tx-errors.ts).
import { useCallback, useEffect, useState } from "react";
import type { Keypair } from "@solana/web3.js";
import { privyService } from "@/lib/privy-service";
import { isOAuthReturn, withoutOAuthParams } from "./redirect";
import { signLocally, type LocalSession } from "./session-key";
import { QuoteChangedError, TxError, explainTxError } from "./tx-errors";
import { limitNotice } from "@/features/protection/notice";
import { backgroundFetch } from "@/features/protection/backoff";

export interface TxBody {
  kind:
    | "buy"
    | "sell"
    | "claim"
    | "create_session"
    | "revoke_session"
    | "dispute"
    | "place_exit"
    | "cancel_exit";
  marketId?: string;
  outcome?: number;
  amountE6?: string;
  sharesE6?: string;
  minOutE6?: string;
  sessionPubkey?: string;
  expiresTs?: number;
  previousSessionPubkey?: string;
  hasLocalKey?: boolean;
  /** dispute: the reason text; its sha256 is signed on chain (spec 0017 AC-14). */
  reason?: string;
  /** place_exit: the trigger chance; cancel_exit: the order's direction (spec 0019 AC-32). */
  triggerBps?: number;
  direction?: number;
}

export interface RunTxOptions {
  /** Sign a buy or sell locally with the browser session key: no wallet popup (spec 0016 AC-12). */
  session?: LocalSession;
  /** Keys that co sign locally after the wallet (a swept previous session key on create or revoke). */
  coSigners?: Keypair[];
}

/** What the server knows about the viewer from the cookies (app/page.tsx). */
export interface ServerViewer {
  /** A Privy session cookie exists (nothing verified). */
  sessionHint: boolean;
  /** The verified wallet address, or null. */
  address: string | null;
  /** The verified Privy user id, or null. */
  userId: string | null;
}

interface Built {
  transaction: string;
  lastValidBlockHeight: number;
  signer: "owner" | "session";
  coSigners?: string[];
  /** buy/sell: the build route's quote from the chain account at build time
   * (shares for a buy, payout after the fee for a sell), e6. */
  quote?: { outE6: string; feeE6: string };
}

const readJson = async <T>(res: Response): Promise<T> => {
  const j = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
  const limited = limitNotice(res);
  if (limited) throw new TxError(limited, "rate_limited");
  if (!res.ok) throw new TxError(j.error ?? `Request failed (${res.status})`, j.code ?? null);
  return j;
};

/** Headers for an API call: the identity token when the root holds one; the cookies carry the rest. */
export const apiHeaders = async (): Promise<Record<string, string>> => {
  const token = await privyService.identityToken().catch(() => null);
  return { "content-type": "application/json", ...(token ? { "privy-id-token": token } : {}) };
};

/** A signed in API call (a POST with `body`, else a GET): Privy's cookies first (no
 * root load, so a session trade never touches Privy); on a 401 the root is asked
 * for the identity token once. A GET waits out a 429 (spec 0020 AC-18); a POST
 * never retries by itself. */
export const authedFetch = async (url: string, body?: unknown): Promise<Response> => {
  const get = body === undefined;
  const init = (headers: Record<string, string>): RequestInit =>
    get ? { headers, cache: "no-store" } : { method: "POST", headers, body: JSON.stringify(body) };
  const send = get ? backgroundFetch : fetch;
  const plain = await send(url, init({ "content-type": "application/json" }));
  if (plain.status !== 401) return plain;
  return send(url, init(await apiHeaders()));
};

const stripOAuthParams = () =>
  history.replaceState(null, "", withoutOAuthParams(window.location.href));

export function useAuth(server: ServerViewer) {
  const [authenticated, setAuthenticated] = useState(!!server.userId);
  const [address, setAddress] = useState<string | null>(server.address);
  const [busy, setBusy] = useState(false);

  // The root is asked once, only when the server could not settle the state: an
  // OAuth return sits in the URL, or a session cookie exists without a verifiable
  // identity token (expired token, or identity tokens off in the Privy app).
  useEffect(() => {
    const oauth = isOAuthReturn(window.location.search);
    if (!oauth && !(server.sessionHint && !server.address)) return;
    let cancelled = false;
    setBusy(true);
    (oauth
      ? privyService.completeSignIn().then(() => privyService.refreshSession())
      : privyService.refreshSession()
    )
      .then((u) => {
        if (cancelled) return;
        setAuthenticated(u.authenticated);
        setAddress(u.address);
      })
      .catch((err: unknown) => console.warn("[privy] session refresh failed:", err))
      .finally(() => {
        // A code is single use: strip it on success and failure alike.
        if (oauth) stripOAuthParams();
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [server.sessionHint, server.address]);

  const login = useCallback(async () => {
    setBusy(true);
    try {
      const result = await privyService.signIn();
      if (result === "signed-in") window.location.reload();
    } catch (err) {
      console.error("[privy] sign in failed:", err);
    } finally {
      setBusy(false);
    }
  }, []);

  const logout = useCallback(async () => {
    setBusy(true);
    try {
      await privyService.signOut();
    } finally {
      window.location.reload();
    }
  }, []);

  const runTx = useCallback(
    async (body: TxBody, opts: RunTxOptions = {}): Promise<string> => {
      if (!address) throw new Error("Sign in and connect a wallet first.");
      try {
        const useSession =
          opts.session && ["buy", "sell", "place_exit", "cancel_exit"].includes(body.kind);
        const request = useSession ? { ...body, sessionPubkey: opts.session!.sessionPubkey } : body;
        const built = await readJson<Built>(
          await authedFetch("/api/tx/build", { ...request, address }),
        );
        // Never sign a trade the program would reject on slippage: the chain quote is
        // below what the trader accepted, so they see the new number first.
        if (built.quote && body.minOutE6 && BigInt(built.quote.outE6) < BigInt(body.minOutE6))
          throw new QuoteChangedError(BigInt(built.quote.outE6));

        let signedTransaction: string;
        if (built.signer === "session") {
          // The session key pays and is the only signer: sign locally, no wallet call (AC-12).
          if (!opts.session) throw new Error("No active trading session.");
          signedTransaction = signLocally(built.transaction, [opts.session.keypair]);
        } else {
          signedTransaction = await privyService.signTransaction({
            address,
            transaction: built.transaction,
          });
          // A swept previous session key co signs after the wallet (its signature slot stays open).
          const wanted = new Set(built.coSigners ?? []);
          const local = (opts.coSigners ?? []).filter((k) => wanted.has(k.publicKey.toBase58()));
          if (wanted.size > local.length)
            throw new Error(
              "The previous session key is not in this browser; end it from the device that holds it.",
            );
          if (local.length > 0) signedTransaction = signLocally(signedTransaction, local);
        }

        // marketId rides along so the server can mirror a first trade on a fresh market;
        // sessionPubkey so the session's spend row is bumped in the same request.
        const exec = await readJson<{ signature: string }>(
          await authedFetch("/api/tx/execute", {
            signedTransaction,
            lastValidBlockHeight: built.lastValidBlockHeight,
            marketId: body.marketId,
            sessionPubkey: built.signer === "session" ? opts.session?.sessionPubkey : undefined,
            disputeReason: body.kind === "dispute" ? body.reason : undefined,
          }),
        );
        return exec.signature;
      } catch (err) {
        if (err instanceof QuoteChangedError) throw err;
        throw new Error(explainTxError(err));
      }
    },
    [address],
  );

  const faucet = useCallback(async (): Promise<void> => {
    await readJson(await authedFetch("/api/faucet", { address }));
  }, [address]);

  return { ready: !busy, authenticated, address, login, logout, runTx, faucet };
}
