"use client";
import { fromE6, HOLD_KIND, MARKET_STATUS, toE6 } from "@gev/domain/program";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { toneBg, toneText } from "@/components/trade/palette";
import { cn } from "@/lib/cn";
import { QuoteChangedError } from "@/features/account/tx-errors";
import { claimableOf, positionWorth } from "@/features/portfolio/calc";
import {
  chanceOf,
  minOutOf,
  noCounterBet,
  payoutIfNowE6,
  quoteBuy,
  quoteSell,
  type BuyQuote,
  type FeeRates,
  type Holding,
  type SellQuote,
} from "./quote";
import { positionFor, type MarketView, type TradeIntent } from "./types";
import { ExitOrders, type ExitControls } from "./ExitOrders";

const NO_HOLDING: Holding = { shares: 0n, costBasis: 0n };

const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const usd = (e6: bigint) =>
  `$${fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const shareUnits = (e6: bigint) =>
  fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: 2 });
const clock = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const nowSecs = () => Math.floor(Date.now() / 1000);

/** The trade quote for the ticket: exactly the program's pool math (quote.ts). */
function quoteFor(
  market: MarketView,
  side: "buy" | "sell",
  outcome: number,
  amount: bigint,
  held: Holding,
  fees: FeeRates,
): BuyQuote | SellQuote {
  return side === "buy"
    ? quoteBuy(market, outcome, amount, fees)
    : quoteSell(market, outcome, amount, held, fees);
}

/** Why trading is stopped, in the words the panel shows. */
function haltText(market: MarketView, tradingClosed: boolean): string {
  if (tradingClosed) return `Trading closed ${clock(market.tradingClosesAt)}. `;
  if (market.holdKind === HOLD_KIND.admin)
    return "Trading is paused while the market is reviewed. ";
  if (market.holdKind === HOLD_KIND.earlyHalt)
    return "Trading stopped: the result is already known. ";
  return "Trading is paused for this market. ";
}

/** The order ticket for one pool (spec 0018 AC-5), the right column of the market
 * popup: the chance per outcome with what a share pays if it ended now, quick
 * amounts, a buy/sell preview and the one amber submit. */
export function TradeTicket({
  market,
  fees,
  connected,
  onConnect,
  onTrade,
  onClaim,
  session = null,
  exit = null,
}: {
  market: MarketView;
  /** Config.trading_fee_bps and fee_pool_bps (app/page.tsx reads them from the chain). */
  fees: FeeRates;
  connected: boolean;
  onConnect: () => void;
  /** Resolves when the trade went through or failed with a shown notice; rejects
   * with QuoteChangedError when the chain quote is below the accepted minimum. */
  onTrade: (intent: TradeIntent) => Promise<void>;
  onClaim: (marketId: string) => void;
  /** The trading session (spec 0016 AC-12): popup free until `until`, or the reason the wallet will ask. */
  session?: { until: number | null; fallbackReason: string | null } | null;
  /** Exit orders (spec 0019 AC-32), when signed in. */
  exit?: ExitControls | null;
}) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [outcome, setOutcome] = useState(0);
  const [input, setInput] = useState("10");
  const [busy, setBusy] = useState(false);
  // The chain quote came back below the tolerance: show it and let the trader confirm.
  const [requote, setRequote] = useState<bigint | null>(null);
  // The clock drives the end of trading; refresh it every 5 s.
  const [nowS, setNowS] = useState(nowSecs);
  useEffect(() => {
    const id = setInterval(() => setNowS(nowSecs()), 5_000);
    return () => clearInterval(id);
  }, []);

  const n = market.outcomeLabels.length;
  const safeOutcome = outcome < n ? outcome : 0;
  // The live chance from the realtime channel wins over the row snapshot until the next refetch.
  const prices = useMemo(() => market.livePricesBps ?? chanceOf(market), [market]);
  const finalized =
    market.status === MARKET_STATUS.RESOLVED || market.status === MARKET_STATUS.VOID;
  // The program closes trading by the clock (require_tradable): past trading close
  // a market still reads "open" until the keeper settles it, but it cannot trade.
  const tradingClosed = market.tradingClosesAt > 0 && nowS >= market.tradingClosesAt;
  const open = market.status === MARKET_STATUS.OPEN && !tradingClosed;
  const holding: Holding = positionFor(market, safeOutcome) ?? NO_HOLDING;
  const heldShares = holding.shares;
  const hasPosition = market.positions.some((p) => p.shares > 0n);
  const labels = market.outcomeLabels;

  const amount = useMemo(() => {
    const v = Number(input);
    return Number.isFinite(v) && v > 0 ? toE6(v) : 0n;
  }, [input]);
  // A "price moved" confirmation belongs to the exact trade it was quoted for:
  // any change to the trade drops it, so Confirm never sends another trade with
  // that trade's minimum.
  useEffect(() => setRequote(null), [side, safeOutcome, amount, market.marketId]);

  const preview = useMemo(
    () => (amount > 0n ? quoteFor(market, side, safeOutcome, amount, holding, fees) : null),
    [market, side, safeOutcome, amount, holding, fees],
  );
  const quoted = preview ? (preview.kind === "buy" ? preview.shares : preview.payout) : 0n;

  const send = async (minOut: bigint) => {
    setBusy(true);
    setRequote(null);
    try {
      await onTrade({ marketId: market.marketId, side, outcome: safeOutcome, amount, minOut });
    } catch (e) {
      if (e instanceof QuoteChangedError) setRequote(e.outE6);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (!connected) return onConnect();
    // Re-quote at the moment of sending, from the latest pool the panel has.
    const fresh = amount > 0n ? quoteFor(market, side, safeOutcome, amount, holding, fees) : null;
    if (!fresh || !fresh.ok) return;
    void send(minOutOf(fresh.kind === "buy" ? fresh.shares : fresh.payout));
  };

  return (
    <div className="flex flex-col gap-2.5 font-data text-[13px]">
      {finalized ? (
        <FinalizedView market={market} onClaim={onClaim} />
      ) : !open ? (
        <p className="text-content-muted">
          {haltText(market, tradingClosed)}
          {market.resolveAt > nowS
            ? `Resolves at ${clock(market.resolveAt)}.`
            : "Awaiting its resolution."}
        </p>
      ) : (
        <>
          {hasPosition && <PositionPnl market={market} fees={fees} />}
          <SegTabs
            value={side}
            onChange={setSide}
            options={[
              ["buy", "Buy"],
              ["sell", "Sell"],
            ]}
          />
          <div className="grid grid-cols-2 gap-2">
            {labels.map((label, i) => (
              <button
                key={label}
                type="button"
                aria-pressed={i === safeOutcome}
                onClick={() => setOutcome(i)}
                className={cn(
                  "rounded-control border px-3 py-2 text-left transition-colors",
                  i === safeOutcome
                    ? "border-content-muted bg-surface-raised text-content"
                    : "border-hairline text-content-muted hover:bg-surface-raised",
                )}
              >
                <div className="flex items-center gap-1.5 text-[12px] uppercase tracking-wider">
                  <span className={cn("h-1.5 w-1.5 rounded-full", toneBg(labels, i))} />
                  {label}
                </div>
                <div className={cn("text-[15px] font-semibold", toneText(labels, i))}>
                  {pct(prices[i] ?? 0)}
                </div>
                <div className="text-[11px] text-content-faint">
                  {noCounterBet(market, i, market.seedShares)
                    ? "no counter bet yet"
                    : `pays ${usd(payoutIfNowE6(market, i))} per share if it ended now`}
                </div>
              </button>
            ))}
          </div>

          <label className="flex flex-col gap-1">
            <span className="flex items-center justify-between text-[12px] uppercase tracking-wider text-content-muted">
              <span>
                {side === "buy" ? "Amount (tUSDC)" : `Shares (hold ${fromE6(heldShares)})`}
              </span>
              {side === "sell" && heldShares > 0n && (
                <button
                  type="button"
                  onClick={() => setInput(String(fromE6(heldShares)))}
                  className="normal-case text-primary hover:underline"
                >
                  Max
                </button>
              )}
            </span>
            <span className="flex items-center rounded-control border border-hairline bg-ground px-3 focus-within:border-primary">
              <input
                inputMode="decimal"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                className="min-w-0 flex-1 bg-transparent py-2 text-[16px] text-content outline-none"
              />
              <span className="text-[12px] text-content-muted">
                {side === "buy" ? "tUSDC" : "shares"}
              </span>
            </span>
          </label>
          {side === "buy" && (
            <div className="flex gap-1.5">
              {["10", "50", "100"].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setInput(v)}
                  className="h-7 flex-1 rounded-control border border-hairline text-[12px] text-content-muted hover:bg-surface-raised hover:text-content"
                >
                  {v}
                </button>
              ))}
            </div>
          )}

          {preview && (
            <dl className="flex flex-col gap-1 rounded-control border border-hairline bg-ground p-2 text-content-muted">
              <Row
                k={side === "buy" ? "Est. shares" : "Est. payout"}
                v={preview.kind === "buy" ? shareUnits(preview.shares) : usd(preview.payout)}
              />
              <Row k="Avg price" v={usd(BigInt(preview.avgPriceBps) * 100n)} />
              <Row k={`Fee (${(fees.tradingFeeBps / 100).toFixed(1)}%)`} v={usd(preview.fee)} />
              <Row
                k="At least"
                v={preview.kind === "buy" ? shareUnits(minOutOf(quoted)) : usd(minOutOf(quoted))}
              />
              <Row k="New chance" v={pct(preview.chanceAfterBps)} />
              {preview.kind === "buy" && preview.ok && (
                <Row
                  k="Pays if it ended now"
                  v={usd((preview.shares * preview.payoutPerShareAfterE6) / 1_000_000n)}
                />
              )}
              <Row k="Trading closes" v={clock(market.tradingClosesAt)} />
              {!preview.ok && (
                <p className="text-no">
                  {preview.reason === "too_small"
                    ? "Below the minimum of 0.01 tUSDC."
                    : preview.reason === "insufficient_shares"
                      ? "You hold fewer shares than that."
                      : "Enter a valid amount for this outcome."}
                </p>
              )}
            </dl>
          )}

          {requote !== null ? (
            <div className="flex flex-col gap-2 rounded-control border border-no/50 bg-ground p-2 text-[12px]">
              <span className="text-no">
                Price moved: now {side === "buy" ? `${shareUnits(requote)} shares` : usd(requote)}.
              </span>
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  onClick={() => void send(minOutOf(requote))}
                  disabled={busy}
                  className="flex-1 justify-center"
                >
                  Confirm
                </Button>
                <Button
                  onClick={() => setRequote(null)}
                  disabled={busy}
                  className="flex-1 justify-center"
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="primary"
              onClick={submit}
              disabled={busy || !preview || !preview.ok}
              className="justify-center"
            >
              {!connected
                ? "Connect wallet"
                : busy
                  ? "Sending…"
                  : side === "buy"
                    ? `Buy ${labels[safeOutcome]}${amount > 0n ? ` for ${fromE6(amount)} tUSDC` : ""}`
                    : `Sell ${labels[safeOutcome]}`}
            </Button>
          )}
          {side === "sell" && exit && heldShares > 0n && (
            <ExitOrders
              market={market}
              outcome={safeOutcome}
              held={heldShares}
              chanceNow={prices[safeOutcome] ?? 0}
              fees={fees}
              exit={exit}
            />
          )}
          {connected && session?.until && (
            <p className="text-[12px] text-content-faint">
              Popup free until{" "}
              {new Date(session.until * 1000).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </p>
          )}
          {connected && !session?.until && session?.fallbackReason && (
            <p className="text-[12px] text-content-faint">
              Wallet approval needed: {session.fallbackReason}.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function FinalizedView({ market, onClaim }: { market: MarketView; onClaim: (id: string) => void }) {
  const resolved = market.status === MARKET_STATUS.RESOLVED;
  const payout = claimableOf(market);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-content">
        {resolved
          ? `Resolved: ${market.outcomeLabels[market.winningOutcome ?? 0] ?? "unknown"}`
          : "Voided: claim your refund (the trading fee is not refunded)."}
      </p>
      {market.positions.length > 0 && (
        <Button
          variant="primary"
          onClick={() => onClaim(market.marketId)}
          className="justify-center"
        >
          {payout > 0n ? `Claim ${usd(payout)}` : "Close position (nothing to pay out)"}
        </Button>
      )}
    </div>
  );
}

function PositionPnl({ market, fees }: { market: MarketView; fees: FeeRates }) {
  const value = positionWorth(market, fees);
  const cost = market.positions.reduce((acc, p) => acc + p.costBasis, 0n);
  const pnl = value - cost;
  const up = pnl >= 0n;
  return (
    <div className="flex items-center justify-between rounded-control border border-hairline bg-ground p-2 text-[12px]">
      <span className="text-content-muted">Your position</span>
      <span className="text-content">{usd(value)}</span>
      <span className={up ? "text-yes" : "text-no"}>
        {up ? "+" : "-"}
        {usd(pnl < 0n ? -pnl : pnl)}
      </span>
    </div>
  );
}

function SegTabs<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: [T, string][];
}) {
  return (
    <div className="flex rounded-control border border-hairline p-0.5">
      {options.map(([v, label]) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={cn(
            "flex-1 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-[13px] transition-colors",
            value === v
              ? "bg-surface-raised text-content"
              : "text-content-muted hover:text-content",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between">
      <dt>{k}</dt>
      <dd className="text-content">{v}</dd>
    </div>
  );
}
