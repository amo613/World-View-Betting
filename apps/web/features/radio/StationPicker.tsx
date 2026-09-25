"use client";
import { Play } from "@phosphor-icons/react";
import { cn } from "@/lib/cn";
import type { NearStation, Station } from "./types";

/** The nearby-stations list (spec 0014 AC-3): closest first, click to play.
 * A cluster click on the map layer zooms instead of playing (AC-2); that
 * belongs to the map's own click handling, not this list. */
export function StationPicker({
  stations,
  activeUuid,
  onPlay,
}: {
  stations: readonly NearStation[];
  activeUuid?: string | null;
  onPlay: (station: Station) => void;
}) {
  if (stations.length === 0) {
    return <p className="py-4 text-center text-[12px] text-content-faint">No stations nearby.</p>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {stations.map(({ station, distanceKm }) => (
        <li key={station.uuid}>
          <button
            onClick={() => onPlay(station)}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-control border border-hairline bg-ground px-2 py-1.5 text-left transition-colors hover:bg-surface-raised",
              activeUuid === station.uuid && "border-primary",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Play size={12} weight="fill" className="shrink-0 text-content-faint" />
              <span className="truncate text-[13px] text-content">{station.name}</span>
            </span>
            <span className="shrink-0 text-[11px] text-content-faint">
              {station.country}
              {Number.isFinite(distanceKm) ? ` · ${Math.round(distanceKm)} km` : ""}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
