"use client";
// The trading session state (spec 0016 child 0016-session-keys), TikTok Battle
// Bet parity: the browser key (localStorage) is only ever trusted when the chain
// holds its session PDA (/api/session reads the PDA and the key's SOL). `start`
// makes the one wallet approval, revoking the previous ON CHAIN key in the same
// transaction; `end` revokes and sweeps, and ALWAYS clears the local key, so a
// dead key can never wedge the browser. `usable` is what the trade path checks;
// `fallbackReason` explains why the wallet asks instead (AC-12).
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Keypair } from "@solana/web3.js";
import {
  SESSION_TTL_S,
  clearSessionKey,
  createSessionKey,
  loadSessionKey,
  storeSessionKey,
  type LocalSession,
} from "./session-key";
import { sessionVerdict, type SessionStatus } from "./session-status";
import type { TxBody } from "./useAuth";
import { backgroundFetch } from "@/features/protection/backoff";

export interface SessionRow {
  sessionPubkey: string;
  expiresTs: number;
  spentE6: string;
  solLamports: string | null;
}
export type { SessionStatus };
export interface SessionState {
  status: SessionStatus;
  local: LocalSession | null;
  /** The on chain session backing the local key, else null. */
  row: SessionRow | null;
  /** Unix seconds; from the chain when it exists, else the local key. */
  expiresTs: number | null;
  spentE6: bigint;
  solLamports: bigint | null;
  /** True when trades can be signed locally with no wallet popup. */
  usable: boolean;
  /** Why the wallet popup will appear instead, else null. */
  fallbackReason: string | null;
  busy: boolean;
  refresh: () => Promise<void>;
  start: (ttlS?: number) => Promise<string | void>;
  end: () => Promise<string | void>;
}

export interface RunTxOptions {
  session?: LocalSession;
  coSigners?: Keypair[];
}
type RunTx = (body: TxBody, opts?: RunTxOptions) => Promise<string>;

interface ChainSession {
  sessionPubkey: string;
  expiresTs: number;
  spentE6: string;
  solLamports: string;
}

/** The chain's session for (wallet, key), or for the wallet's mirrored key when no key is given. */
async function fetchChainSession(
  address: string,
  key: string | null,
): Promise<ChainSession | null> {
  const q = key ? `?wallet=${address}&key=${key}` : `?wallet=${address}`;
  const res = await backgroundFetch(`/api/session${q}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`session read failed (${res.status})`);
  const j = (await res.json()) as { session?: ChainSession | null };
  return j.session ?? null;
}

export function useSession(address: string | null, runTx: RunTx): SessionState {
  const [local, setLocal] = useState<LocalSession | null>(null);
  const [chain, setChain] = useState<ChainSession | null>(null);
  /** A session on chain for a key this browser does not hold (another device). */
  const [foreign, setForeign] = useState<ChainSession | null>(null);
  const [chainKnown, setChainKnown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(async () => {
    if (!address) {
      setLocal(null);
      setChain(null);
      setForeign(null);
      setChainKnown(false);
      return;
    }
    const had = loadSessionKey(address);
    setLocal(had);
    try {
      const mine = had ? await fetchChainSession(address, had.sessionPubkey) : null;
      setChain(mine);
      // A local key the chain does not back is dead: drop it, so nothing ever signs with it.
      if (had && !mine) {
        clearSessionKey(address);
        setLocal(null);
      }
      setForeign(mine ? null : await fetchChainSession(address, null));
      setChainKnown(true);
    } catch {
      setChainKnown(false);
    }
  }, [address]);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(id);
  }, [refresh]);

  // Re-evaluate the moment the key expires while the page is open.
  useEffect(() => {
    const at = chain?.expiresTs ?? local?.expiresTs;
    if (!at) return;
    const ms = at * 1000 - Date.now();
    if (ms <= 0) return;
    const id = setTimeout(() => {
      setTick((t) => t + 1);
      void refresh();
    }, ms + 500);
    return () => clearTimeout(id);
  }, [chain?.expiresTs, local?.expiresTs, refresh]);

  const start = useCallback(
    async (ttlS = SESSION_TTL_S) => {
      if (!address) throw new Error("Sign in first.");
      // One active session per owner (AC-11b): revoke the previous key ONLY when the
      // chain holds it; a revoke of a missing PDA would fail the whole approval.
      const previous = loadSessionKey(address);
      const previousOnChain =
        previous && chain && chain.sessionPubkey === previous.sessionPubkey ? previous : null;
      const previousPubkey = previousOnChain?.sessionPubkey ?? foreign?.sessionPubkey;
      const next = createSessionKey(address, ttlS);
      setBusy(true);
      try {
        const sig = await runTx(
          {
            kind: "create_session",
            sessionPubkey: next.sessionPubkey,
            expiresTs: next.expiresTs,
            previousSessionPubkey: previousPubkey,
            hasLocalKey: !!previousOnChain,
          },
          { coSigners: previousOnChain ? [previousOnChain.keypair] : [] },
        );
        await refresh();
        return sig;
      } catch (err) {
        // The approval failed: forget the new key; a previous on chain key stays valid.
        if (previousOnChain) storeSessionKey(address, previousOnChain);
        else clearSessionKey(address);
        await refresh();
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [address, chain, foreign, runTx, refresh],
  );

  const end = useCallback(async () => {
    if (!address) throw new Error("Sign in first.");
    const key = loadSessionKey(address);
    const mineOnChain = key && chain && chain.sessionPubkey === key.sessionPubkey ? key : null;
    const pubkey = mineOnChain?.sessionPubkey ?? foreign?.sessionPubkey;
    setBusy(true);
    try {
      // Nothing on chain to revoke: the local key is just dropped (no transaction).
      if (!pubkey) return;
      return await runTx(
        { kind: "revoke_session", sessionPubkey: pubkey, hasLocalKey: !!mineOnChain },
        { coSigners: mineOnChain ? [mineOnChain.keypair] : [] },
      );
    } finally {
      clearSessionKey(address); // always gone locally: without the key the browser cannot sign anything
      setBusy(false);
      await refresh();
    }
  }, [address, chain, foreign, runTx, refresh]);

  return useMemo<SessionState>(() => {
    void tick;
    const nowS = Math.floor(Date.now() / 1000);
    const verdict = sessionVerdict({
      local,
      chain: chain
        ? {
            sessionPubkey: chain.sessionPubkey,
            expiresTs: chain.expiresTs,
            solLamports: BigInt(chain.solLamports),
          }
        : null,
      nowS,
    });
    let fallbackReason = verdict.fallbackReason;
    if (!local && foreign && foreign.expiresTs > nowS)
      fallbackReason = "this browser holds no session key (a session exists on another device)";
    // Until the chain answered, a local key counts as pending, not as dead.
    const status: SessionStatus = local && !chainKnown ? "none" : verdict.status;
    return {
      status,
      local,
      row: chain
        ? {
            sessionPubkey: chain.sessionPubkey,
            expiresTs: chain.expiresTs,
            spentE6: chain.spentE6,
            solLamports: chain.solLamports,
          }
        : null,
      expiresTs: chain?.expiresTs ?? local?.expiresTs ?? null,
      spentE6: chain ? BigInt(chain.spentE6) : 0n,
      solLamports: chain ? BigInt(chain.solLamports) : null,
      usable: chainKnown && verdict.usable,
      fallbackReason: chainKnown ? fallbackReason : local ? "checking the session on chain" : null,
      busy,
      refresh,
      start,
      end,
    };
  }, [local, chain, foreign, chainKnown, busy, tick, refresh, start, end]);
}
