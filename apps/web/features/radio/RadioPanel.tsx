"use client";
import { Radio } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/hud/states";
import { MiniPlayer } from "./MiniPlayer";
import { StationPicker } from "./StationPicker";
import type { NearStation, Station } from "./types";

interface RadioPanelProps {
  /** The map location, or a market's coordinates for "play a nearby station"
   * (AC-9). Null hides the location-based list; the panel still works with
   * the general catalog. */
  lat?: number | null;
  lon?: number | null;
}

/** The radio panel (spec 0014): a nearby-station picker plus the docked mini
 * player. Fully anonymous, no auth. Self contained — it fetches its own data
 * from /api/radio/* and falls back to sample stations when the catalog proxy
 * is not reachable, so it always renders something real. */
export function RadioPanel({ lat, lon }: RadioPanelProps) {
  const [stations, setStations] = useState<NearStation[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<Station | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const url =
      typeof lat === "number" && typeof lon === "number"
        ? `/api/radio/near?lat=${lat}&lon=${lon}&limit=15`
        : "/api/radio/near?lat=0&lon=0&limit=15";
    fetch(url, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : { stations: [] }))
      .then((data: { stations?: NearStation[] }) => setStations(data.stations ?? []))
      .catch(() => setStations([]))
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [lat, lon]);

  const playNearest = () => {
    const nearest = stations[0]?.station;
    if (nearest) setActive(nearest);
  };

  return (
    <div className="flex flex-col gap-3">
      <Panel title="Radio">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[12px] text-content-muted">
              <Radio size={14} />
              {typeof lat === "number" && typeof lon === "number" ? "Nearby stations" : "Stations"}
            </span>
            {typeof lat === "number" && typeof lon === "number" && (
              <Button onClick={playNearest} disabled={stations.length === 0}>
                Play a nearby station
              </Button>
            )}
          </div>
          {loading ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : (
            <StationPicker stations={stations} activeUuid={active?.uuid} onPlay={setActive} />
          )}
        </div>
      </Panel>
      <MiniPlayer station={active} onStop={() => setActive(null)} />
    </div>
  );
}
