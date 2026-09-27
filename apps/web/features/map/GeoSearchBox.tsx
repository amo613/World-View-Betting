"use client";
// The geocoder search box (spec 0005 AC-11): debounced, no per keystroke
// autocomplete against the public instance — /api/geocode already proxies,
// sets a User Agent, and caches. Selecting a result triggers MapShell's flyTo.
import { MagnifyingGlass } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Spinner } from "@/components/hud/states";
import { useT } from "@/features/i18n/useT";
import { isQueryTooShort, type GeocodeResult } from "./geocode";

const DEBOUNCE_MS = 450;

interface GeocodeApiResponse {
  results?: GeocodeResult[];
}

export function GeoSearchBox({ onSelect }: { onSelect: (result: GeocodeResult) => void }) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    if (isQueryTooShort(query)) {
      setResults([]);
      setLoading(false);
      setBusy(false);
      return;
    }
    setLoading(true);
    const id = ++requestId.current;
    const timer = setTimeout(() => {
      fetch(`/api/geocode?q=${encodeURIComponent(query)}`)
        .then((res) => {
          // Busy (the platform's 1 per second pace) or rate limited: say so, no retry.
          if (requestId.current === id) setBusy(res.status === 503 || res.status === 429);
          return res.ok ? (res.json() as Promise<GeocodeApiResponse>) : { results: [] };
        })
        .then((body) => {
          if (requestId.current !== id) return; // a newer query already superseded this one
          setResults(body.results ?? []);
          setOpen(true);
        })
        .catch(() => {
          if (requestId.current === id) setResults([]);
        })
        .finally(() => {
          if (requestId.current === id) setLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const select = (r: GeocodeResult) => {
    onSelect(r);
    setQuery(r.name);
    setOpen(false);
  };

  return (
    <div className="pointer-events-auto absolute left-2 top-[52px] z-10 w-64 md:left-1/2 md:-translate-x-1/2">
      <div className="hud-surface flex items-center gap-2 rounded-control px-2 py-1.5">
        <MagnifyingGlass size={14} className="shrink-0 text-content-faint" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => results.length > 0 && setOpen(true)}
          placeholder={t("map.searchPlace")}
          aria-label={t("map.searchLabel")}
          className="w-full min-w-0 bg-transparent font-data text-[13px] text-content outline-none placeholder:text-content-faint"
        />
        {loading && <Spinner className="shrink-0" />}
      </div>
      {busy && !loading && (
        <p className="hud-surface mt-1 rounded-control px-2 py-1 text-[12px] text-content-muted">
          {t("map.searchBusy")}
        </p>
      )}
      {open && results.length > 0 && (
        <ul className="mt-1 max-h-60 overflow-auto rounded-control border border-hairline bg-surface shadow-xl">
          {results.map((r) => (
            <li key={`${r.name}-${r.longitude}-${r.latitude}`}>
              <button
                onClick={() => select(r)}
                className="block w-full px-2 py-1.5 text-left font-data text-[12px] text-content hover:bg-surface-raised"
              >
                {r.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
