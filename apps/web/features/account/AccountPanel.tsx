"use client";
// The account / profile view (spec 0004 + 0013: identity is the wallet). Shows the
// signed-in wallet, its live SOL + TestUSDC balances, the faucet, the trading
// session, and a quick link to the Portfolio. No separate route: it lives as a HUD
// panel like the others.
import { NotificationSettings } from "@/features/alerts/NotificationSettings";
import { ProfileSetting } from "./ProfileSetting";
import { fromE6 } from "@gev/domain/program";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Badge, Card, DataRow, Section, StatTiles } from "@/components/ui/Card";
import { remaining } from "@/components/hud/StatusBar";
import type { SessionState } from "./useSession";
import { backgroundFetch } from "@/features/protection/backoff";

interface Balances {
  solLamports?: string;
  usdcE6?: string;
  error?: string;
}

const usd = (e6: string) =>
  `$${fromE6(BigInt(e6)).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const sol = (lamports: string) =>
  (Number(lamports) / 1_000_000_000).toLocaleString(undefined, { maximumFractionDigits: 4 });

const DURATIONS: { label: string; ttlS: number }[] = [
  { label: "24 hours", ttlS: 24 * 3600 },
  { label: "3 days", ttlS: 3 * 24 * 3600 },
  { label: "7 days", ttlS: 7 * 24 * 3600 },
];

export function AccountPanel({
  address,
  authenticated,
  onFaucet,
  onSignIn,
  onSignOut,
  onNavigate,
  session,
  onStartSession,
  onEndSession,
}: {
  address: string | null;
  authenticated: boolean;
  onFaucet: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onNavigate: (nav: "portfolio") => void;
  session: SessionState;
  onStartSession: (ttlS: number) => void;
  onEndSession: () => void;
}) {
  const [bal, setBal] = useState<Balances | null>(null);
  const [copied, setCopied] = useState(false);
  const [ttlS, setTtlS] = useState(DURATIONS[0]!.ttlS);

  const load = useCallback(async () => {
    if (!address) return;
    try {
      const b = await backgroundFetch(`/api/account?wallet=${address}`, { cache: "no-store" }).then(
        (r) => r.json() as Promise<Balances>,
      );
      setBal(b);
    } catch {
      setBal({ error: "Balances unavailable" });
    }
  }, [address]);

  useEffect(() => {
    void load();
  }, [load]);

  const copy = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard blocked — no-op */
    }
  };

  if (!authenticated || !address) {
    return (
      <div className="flex flex-col gap-3 font-data text-[13px]">
        <p className="text-content-muted">
          Sign in to see your wallet, balances, and positions. Your wallet is your identity — no
          email or password required.
        </p>
        <Button variant="primary" onClick={onSignIn} className="justify-center">
          Sign in
        </Button>
      </div>
    );
  }

  const lowSol = !!bal?.solLamports && Number(bal.solLamports) < 50_000_000;
  return (
    <div className="flex flex-col gap-2 font-sans text-[13px]">
      {/* Identity block: the wallet chip with copy. */}
      <div className="flex items-center justify-between rounded-panel border border-hairline bg-surface p-3">
        <div className="min-w-0">
          <div className="font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
            Wallet · your identity
          </div>
          <button
            onClick={copy}
            className="mt-0.5 font-data text-[14px] font-semibold text-content hover:text-primary"
            title="Copy address"
          >
            {address.slice(0, 6)}…{address.slice(-6)}
          </button>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Badge kind="source">Solana devnet</Badge>
          <button
            onClick={copy}
            className="font-data text-[11px] text-content-faint hover:text-content"
          >
            {copied ? "copied" : "copy"}
          </button>
        </div>
      </div>

      <StatTiles cols={2}>
        <Card
          label="TestUSDC"
          value={bal?.usdcE6 ? usd(bal.usdcE6) : bal?.error ? "—" : "…"}
          sub="the betting currency"
        />
        <Card
          label="SOL · fees"
          value={bal?.solLamports ? sol(bal.solLamports) : bal?.error ? "—" : "…"}
          tone={lowSol ? "no" : undefined}
          sub={lowSol ? "low: use the faucet" : "network fees and rent"}
        />
      </StatTiles>
      {bal?.error && <p className="font-data text-[12px] text-no">{bal.error}</p>}

      <Button variant="primary" onClick={onFaucet} className="justify-center">
        Faucet: 1,000 tUSDC {lowSol ? "+ SOL" : ""}
      </Button>

      <ProfileSetting address={address} />
      <NotificationSettings />

      {/* Trading session (spec 0016 AC-11 to AC-13): one approval, then popup free trades. */}
      <Section
        label="Trading session"
        right={
          session.status === "active" ? (
            <Badge kind="live">active</Badge>
          ) : session.status === "low_sol" ? (
            <Badge kind="stale">low SOL</Badge>
          ) : session.status === "expired" ? (
            <Badge kind="stale">expired</Badge>
          ) : (
            <Badge>none</Badge>
          )
        }
      >
        {session.status === "active" || session.status === "low_sol" ? (
          <div className="flex flex-col gap-2">
            <dl>
              <DataRow
                label="Key"
                value={`${session.local?.sessionPubkey.slice(0, 4)}…${session.local?.sessionPubkey.slice(-4)}`}
              />
              <DataRow
                label="Expires in"
                value={session.expiresTs ? remaining(session.expiresTs, Date.now()) : "—"}
              />
              <DataRow label="Spent" value={usd(session.spentE6.toString())} />
              <DataRow
                label="SOL for fees"
                value={session.solLamports !== null ? sol(session.solLamports.toString()) : "…"}
                tone={session.status === "low_sol" ? "no" : undefined}
              />
              <DataRow label="Spend cap" value="none" />
            </dl>
            {session.status === "low_sol" && (
              <p className="font-data text-[12px] text-no">
                The session key is low on SOL, so trades will ask the wallet. Start a new session to
                top it up.
              </p>
            )}
            <p className="font-data text-[11px] text-content-faint">
              Buys and sells are signed by this key in the browser, no popup.
            </p>
            <Button onClick={onEndSession} disabled={session.busy} className="justify-center">
              {session.busy ? "Working…" : "End session"}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {session.status === "expired" && (
              <p className="font-data text-[12px] text-no">
                Your trading session expired. Trades ask the wallet until you start a new one.
              </p>
            )}
            {session.status === "orphan" && (
              <p className="font-data text-[12px] text-no">
                This browser's session key is not on chain (the approval never landed or the session
                was ended elsewhere). It was dropped; start a new session.
              </p>
            )}
            {session.status === "none" && session.fallbackReason && (
              <p className="font-data text-[12px] text-content-faint">
                Trades ask the wallet: {session.fallbackReason}.
              </p>
            )}
            <label className="flex items-center justify-between font-data text-[12px] text-content-muted">
              <span>Duration</span>
              <select
                value={ttlS}
                onChange={(e) => setTtlS(Number(e.target.value))}
                className="rounded-control border border-hairline bg-ground px-2 py-1 text-content"
              >
                {DURATIONS.map((d) => (
                  <option key={d.ttlS} value={d.ttlS}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="primary"
              onClick={() => onStartSession(ttlS)}
              disabled={session.busy}
              className="justify-center"
            >
              {session.busy
                ? "Waiting for approval…"
                : `Allow trading for ${DURATIONS.find((d) => d.ttlS === ttlS)?.label ?? "24 hours"}`}
            </Button>
            <p className="font-data text-[11px] text-content-faint">
              One wallet approval; then trades are signed in the browser with no popup. The key gets
              0.02 SOL for fees.
            </p>
          </div>
        )}
      </Section>

      <div className="grid grid-cols-1 gap-2">
        <button
          onClick={() => onNavigate("portfolio")}
          className="rounded-panel border border-hairline bg-surface p-2 text-left hover:bg-surface-raised"
        >
          <div className="font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
            Portfolio
          </div>
          <div className="font-data text-[14px] font-semibold text-content">open ↗</div>
        </button>
      </div>

      <button
        onClick={onSignOut}
        className="rounded-control border border-hairline bg-surface px-3 py-1.5 font-data text-[12px] text-content-muted hover:bg-surface-raised hover:text-content"
      >
        Sign out
      </button>
    </div>
  );
}
