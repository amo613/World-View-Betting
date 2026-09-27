"use client";
// Browser-side price-ticks client (spec 0010's chart): fetches
// /api/markets/[id]/ticks. On failure it renders an empty chart (honest "no
// history yet") — never a fabricated sample series.
import { useEffect, useState } from "react";
import type { MarketTicksResponse, PriceTick } from "./ticks";
import { backgroundFetch } from "@/features/protection/backoff";

/** The ranges /api/markets/[id]/ticks serves. */
export type TickRange = "1h" | "24h" | "7d" | "30d";

export async function fetchMarketTicks(
  marketId: string,
  count = 180,
  range: TickRange = "24h",
): Promise<MarketTicksResponse> {
  const res = await backgroundFetch(
    `/api/markets/${encodeURIComponent(marketId)}/ticks?count=${count}&range=${range}`,
  );
  if (!res.ok) throw new Error(`ticks fetch failed: ${res.status}`);
  return (await res.json()) as MarketTicksResponse;
}

export interface UseMarketTicks {
  ticks: PriceTick[];
  loading: boolean;
  /** True when the fetch failed and the chart is showing an empty series. */
  isFallback: boolean;
}

/** Price history for one market over `range`, fetched again when `refresh` moves
 * (the popup bumps it on each live trade). */
export function useMarketTicks(
  marketId: string,
  outcomeLabels: string[],
  range: TickRange = "24h",
  refresh = 0,
): UseMarketTicks {
  const [state, setState] = useState<UseMarketTicks>({
    ticks: [],
    loading: true,
    isFallback: false,
  });

  useEffect(() => {
    let cancelled = false;
    setState({ ticks: [], loading: true, isFallback: false });
    fetchMarketTicks(marketId, 180, range)
      .then((res) => {
        if (!cancelled) setState({ ticks: res.ticks, loading: false, isFallback: false });
      })
      .catch(() => {
        if (!cancelled) setState({ ticks: [], loading: false, isFallback: true });
      });
    return () => {
      cancelled = true;
    };
  }, [marketId, outcomeLabels, range, refresh]);

  return state;
}
