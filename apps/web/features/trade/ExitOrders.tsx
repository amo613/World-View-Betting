"use client";
// "Sell when the chance reaches X" in the ticket (spec 0019 AC-32): the order for
// the chosen outcome, what it would pay at that chance, and the open orders with
// a cancel each. The keeper sells a due order within about 15 seconds.
import { EXIT_DIRECTION, fromE6 } from "@gev/domain/program";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { exitDirection, payoutAtChance, validTrigger, type ExitOrderDto } from "./exit";
import type { FeeRates } from "./quote";
import type { MarketView } from "./types";
import { backgroundFetch } from "@/features/protection/backoff";

/** What the ticket needs to place and cancel orders (Home wires runTx). */
export interface ExitControls {
  wallet: string;
  /** Bumps after every confirmed transaction, so the list refetches. */
  nonce: number;
  place: (marketId: string, outcome: number, triggerBps: number, shares: bigint) => Promise<void>;
  cancel: (marketId: string, outcome: number, direction: number) => Promise<void>;
}

const usd = (e6: bigint) =>
  `$${fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

export function ExitOrders({
  market,
  outcome,
  held,
  chanceNow,
  fees,
  exit,
}: {
  market: MarketView;
  outcome: number;
  held: bigint;
  chanceNow: number;
  fees: FeeRates;
  exit: ExitControls;
}) {
  const [orders, setOrders] = useState<ExitOrderDto[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    void backgroundFetch(`/api/markets/${market.marketId}/exits?wallet=${exit.wallet}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ orders: ExitOrderDto[] }>) : { orders: [] }))
      .then((j) => live && setOrders(j.orders))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [market.marketId, exit.wallet, exit.nonce, tick]);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const triggerBps = Math.round(Number(input) * 100);
  const valid = input !== "" && validTrigger(triggerBps) && Math.abs(triggerBps - chanceNow) >= 50;
  const up = exitDirection(chanceNow, triggerBps) === EXIT_DIRECTION.atOrAbove;
  const estimate = valid
    ? payoutAtChance(market.q, outcome, triggerBps, held, fees.tradingFeeBps)
    : 0n;
  const label = market.outcomeLabels[outcome] ?? `#${outcome + 1}`;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setInput("");
    } finally {
      setBusy(false);
      setTick((t) => t + 1);
    }
  };

  return (
    <section
      aria-label="Exit orders"
      className="flex flex-col gap-1.5 rounded-control border border-hairline bg-ground p-2 text-[12px]"
    >
      <span className="text-content-muted">Sell when the chance of {label} reaches</span>
      <div className="flex gap-2">
        <label className="flex flex-1 items-center gap-1 rounded-control border border-hairline px-2">
          <input
            inputMode="decimal"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={`${Math.round(chanceNow / 100)}`}
            aria-label="Trigger chance in percent"
            className="h-8 min-w-0 flex-1 bg-transparent text-content outline-none"
          />
          <span className="text-content-faint">%</span>
        </label>
        <Button
          onClick={() => void run(() => exit.place(market.marketId, outcome, triggerBps, held))}
          disabled={busy || !valid || held === 0n || estimate === 0n}
          className="justify-center"
        >
          Set exit
        </Button>
      </div>
      {valid && (
        <p className="text-content-faint">
          {up ? "Take profit" : "Stop loss"}: sells your {fromE6(held).toFixed(2)} shares once{" "}
          {label} is {up ? "at or above" : "at or below"} {triggerBps / 100} %, for about{" "}
          {usd(estimate)}.
        </p>
      )}
      {orders.map((o) => (
        <div key={`${o.outcome}:${o.direction}`} className="flex items-center gap-2">
          <span className="flex-1 text-content">
            {market.outcomeLabels[o.outcome]} {o.direction === EXIT_DIRECTION.atOrAbove ? "≥" : "≤"}{" "}
            {o.triggerBps / 100} % · {fromE6(BigInt(o.sharesE6)).toFixed(2)} shares · min{" "}
            {usd(BigInt(o.minPayoutE6))}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => exit.cancel(market.marketId, o.outcome, o.direction))}
            className="text-content-muted hover:text-no"
          >
            Cancel
          </button>
        </div>
      ))}
    </section>
  );
}
