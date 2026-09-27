"use client";
// Watch an area (spec 0019 AC-25): the current view as a rectangle, or a circle
// around a clicked point; the layers whose new events alert, and new markets.
import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { authedFetch } from "@/features/account/useAuth";
import { AREA_LAYERS, type AreaLayer, type Shape } from "./validate";
import { limitNotice } from "@/features/protection/notice";

const LABELS: Record<AreaLayer, string> = {
  quakes: "Earthquakes",
  conflict: "Conflict",
  fires: "Fires",
  disasters: "Disaster alerts",
  cyclones: "Tropical cyclones",
  volcanoes: "Volcanoes",
  storms: "Severe storms",
  outbreaks: "Disease outbreaks",
  ground_stops: "Airport ground stops",
  gps_jam: "GPS interference",
  launches: "Rocket launches",
  sanctions: "Sanctions",
  osint: "Confirmed OSINT events",
};

export function WatchAreaDialog({
  shape,
  onClose,
}: {
  shape: Shape | null;
  onClose: (saved: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [layers, setLayers] = useState<AreaLayer[]>(["quakes", "conflict", "disasters"]);
  const [markets, setMarkets] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    const res = await authedFetch("/api/areas", { name, shape, layers, markets });
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return setError(limitNotice(res) ?? j.error ?? `Not saved (${res.status})`);
    onClose(true);
  };

  return (
    <Dialog.Root open={shape !== null} onOpenChange={(o) => !o && onClose(false)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(420px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-panel border border-hairline bg-surface p-4 font-sans text-[13px] text-content shadow-xl">
          <Dialog.Title className="mb-1 text-[15px] font-semibold">Watch this area</Dialog.Title>
          <Dialog.Description className="mb-3 text-[12px] text-content-muted">
            {shape?.kind === "circle"
              ? `A circle of ${shape.radius_km} km around the point.`
              : "The part of the map you see now."}{" "}
            New events of the layers you pick, and new markets, alert you.
          </Dialog.Description>
          <label className="mb-3 flex flex-col gap-1">
            <span className="text-[12px] text-content-muted">Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Eastern Mediterranean"
              className="rounded-control border border-hairline bg-ground px-2 py-1.5 text-content outline-none focus:border-primary"
            />
          </label>
          <div className="mb-3 grid grid-cols-2 gap-1">
            {AREA_LAYERS.map((l) => (
              <label key={l} className="flex items-center gap-2 text-[12px] text-content-muted">
                <input
                  type="checkbox"
                  checked={layers.includes(l)}
                  onChange={(e) =>
                    setLayers((xs) => (e.target.checked ? [...xs, l] : xs.filter((x) => x !== l)))
                  }
                />
                {LABELS[l]}
              </label>
            ))}
          </div>
          <label className="mb-3 flex items-center gap-2 text-[12px] text-content-muted">
            <input
              type="checkbox"
              checked={markets}
              onChange={(e) => setMarkets(e.target.checked)}
            />
            New markets inside the area
          </label>
          {error && <p className="mb-2 text-[12px] text-no">{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void save()}
              className="flex-1 rounded-control bg-primary px-3 py-2 font-semibold text-primary-fg hover:brightness-110"
            >
              Watch
            </button>
            <button
              type="button"
              onClick={() => onClose(false)}
              className="rounded-control border border-hairline px-3 py-2 text-content-muted hover:text-content"
            >
              Cancel
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
