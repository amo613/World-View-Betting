"use client";
// Analysis (spec 0019 AC-28): headline words spiking against their own week (by distinct publishers),
// countries whose count of a layer is far above their week (z score), and cells where
// several signals meet; a cell or a country opens on the map.
import { useEffect, useState } from "react";
import { backgroundFetch } from "@/features/protection/backoff";

interface Spike {
  word: string;
  today: number;
  usual: number;
  ratio: number;
}
interface Anomaly {
  layer: string;
  country: string;
  today: number;
  usual: number;
  z: number;
}
interface Cell {
  latitude: number;
  longitude: number;
  signals: { layer: string; count: number }[];
}

export function AnalysisPanel({
  onFly,
  onCountry,
}: {
  onFly: (lat: number, lon: number) => void;
  onCountry: (iso: string) => void;
}) {
  const [d, setD] = useState<{
    spikes: Spike[];
    anomalies: Anomaly[];
    convergence: Cell[];
    computedAt: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    backgroundFetch("/api/analysis", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setD)
      .catch(() => setError("The analysis is unavailable right now."));
  }, []);
  if (error) return <p className="text-[12px] text-no">{error}</p>;
  if (!d) return <p className="font-data text-[12px] text-content-faint">Loading…</p>;
  const h = "font-data text-[11px] uppercase tracking-[0.08em] text-content-faint";
  return (
    <div className="flex flex-col gap-3 font-sans text-[13px]">
      <p className="text-[12px] text-content-faint">
        Computed {d.computedAt ? new Date(d.computedAt * 1000).toUTCString().slice(17, 22) : "–"}{" "}
        UTC, every 30 minutes, from the map&apos;s own feeds.
      </p>
      <section className="flex flex-col gap-1">
        <span className={h}>Headline words spiking</span>
        {d.spikes.length === 0 ? (
          <p className="text-[12px] text-content-faint">Nothing unusual today.</p>
        ) : (
          d.spikes.map((s) => (
            <div key={s.word} className="flex justify-between font-data text-[12px]">
              <span className="text-content">{s.word}</span>
              <span className="text-content-muted">
                {s.today} sources today · usual {s.usual}/day · ×{s.ratio}
              </span>
            </div>
          ))
        )}
      </section>
      <section className="flex flex-col gap-1">
        <span className={h}>Unusual countries</span>
        {d.anomalies.length === 0 ? (
          <p className="text-[12px] text-content-faint">No country is far above its week.</p>
        ) : (
          d.anomalies.map((a) => (
            <button
              key={`${a.layer}:${a.country}`}
              type="button"
              onClick={() => onCountry(a.country)}
              className="flex justify-between rounded-control px-1 py-0.5 text-left font-data text-[12px] hover:bg-surface-raised"
            >
              <span className="text-content">
                {a.country} · {a.layer}
              </span>
              <span className="text-content-muted">
                {a.today} vs {a.usual}/day · z {a.z}
              </span>
            </button>
          ))
        )}
      </section>
      <section className="flex flex-col gap-1">
        <span className={h}>Signals converging</span>
        {d.convergence.length === 0 ? (
          <p className="text-[12px] text-content-faint">No cell has three signals at once.</p>
        ) : (
          d.convergence.map((c) => (
            <button
              key={`${c.latitude}:${c.longitude}`}
              type="button"
              onClick={() => onFly(c.latitude, c.longitude)}
              className="flex flex-col rounded-control px-1 py-0.5 text-left hover:bg-surface-raised"
            >
              <span className="font-data text-[12px] text-content">
                {c.latitude.toFixed(0)}°, {c.longitude.toFixed(0)}° · {c.signals.length} signals
              </span>
              <span className="text-[11px] text-content-muted">
                {c.signals.map((s) => `${s.count} ${s.layer.replace(/_/g, " ")}`).join(" · ")}
              </span>
            </button>
          ))
        )}
      </section>
    </div>
  );
}
