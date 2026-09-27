"use client";
// The chart's map event marks for a market and range (spec 0019 AC-12), from
// /api/markets/[id]/events; none on failure.
import { useEffect, useState } from "react";
import type { ChartMark } from "@/components/chart/PriceChart";
import type { ChartEvent } from "./chart-events";
import type { TickRange } from "./useMarketTicks";
import { backgroundFetch } from "@/features/protection/backoff";

export function useChartEvents(marketId: string, range: TickRange): ChartMark[] {
  const [marks, setMarks] = useState<ChartMark[]>([]);
  useEffect(() => {
    let alive = true;
    backgroundFetch(`/api/markets/${encodeURIComponent(marketId)}/events?range=${range}`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ events: ChartEvent[] }>) : { events: [] }))
      .then((d) => {
        if (alive)
          setMarks(d.events.map((e) => ({ t: e.t, kind: "event", outcome: 0, label: e.label })));
      })
      .catch(() => alive && setMarks([]));
    return () => {
      alive = false;
    };
  }, [marketId, range]);
  return marks;
}
