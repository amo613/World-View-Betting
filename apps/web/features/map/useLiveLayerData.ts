"use client";
// Fetches dynamic layer data by viewport + zoom (spec 0005 AC-3, AC-6): one
// debounced request per active dynamic layer whenever the bbox, zoom, or the set
// of active layers changes, and on the refresh clock (every 30 s while the tab is
// visible), since live layers move while the map stands still. Every layer
// request is independent (spec 0016 AC-7):
// each response updates its own entry as it arrives, so a slow or failed layer
// never delays another's data, and a failed refresh keeps the previous data.
// The choropleth (instability) has its own polygon shaped payload (MapShell).
import { useEffect, useState } from "react";
import type { MapLayerResponse } from "./aggregation";
import type { BBox } from "./query";
import { LAYERS, type LayerId } from "./registry";
import { EVENT_LAYERS } from "./timeline";
import { LAYER_REFRESH_MS, refreshTicks } from "./refresh";
import { backgroundFetch } from "@/features/protection/backoff";

const DEBOUNCE_MS = 400;

function bboxKey(bbox: BBox): string {
  return [bbox.minLon, bbox.minLat, bbox.maxLon, bbox.maxLat].map((n) => n.toFixed(3)).join(",");
}

/** Active dynamic layers (excluding the choropleth) worth a live fetch. */
export function fetchableDynamicLayers(activeIds: ReadonlySet<LayerId>): LayerId[] {
  return LAYERS.filter(
    (l) => activeIds.has(l.id) && l.source.kind === "dynamic" && l.archetype !== "choropleth",
  ).map((l) => l.id);
}

export function useLiveLayerData(
  activeIds: ReadonlySet<LayerId>,
  bbox: BBox | null,
  zoom: number,
  /** Event layers' history in seconds (spec 0019 AC-27, AC-31), null for live. */
  sinceSecs: number | null = null,
): Partial<Record<LayerId, MapLayerResponse>> {
  const [data, setData] = useState<Partial<Record<LayerId, MapLayerResponse>>>({});
  const layerIds = fetchableDynamicLayers(activeIds);
  const layerKey = layerIds.join(",");
  const bboxToken = bbox ? bboxKey(bbox) : null;
  const [tick, setTick] = useState(0);

  useEffect(() => refreshTicks(() => setTick((t) => t + 1), LAYER_REFRESH_MS, document), []);

  useEffect(() => {
    if (!bbox || layerIds.length === 0) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const bboxParam = `${bbox.minLon},${bbox.minLat},${bbox.maxLon},${bbox.maxLat}`;
      for (const id of layerIds) {
        const since = sinceSecs !== null && EVENT_LAYERS.has(id) ? `&since=${sinceSecs}` : "";
        backgroundFetch(`/api/map/${id}?bbox=${bboxParam}&zoom=${zoom}${since}`, {
          signal: controller.signal,
        })
          .then((res) => (res.ok ? (res.json() as Promise<MapLayerResponse>) : null))
          .then((json) => {
            if (controller.signal.aborted || !json) return;
            setData((prev) => ({ ...prev, [id]: json }));
          })
          .catch(() => {
            /* aborted or failed: keep the previous data for this layer */
          });
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // layerKey/bboxToken are the stable primitives layerIds/bbox reduce to.
  }, [layerKey, bboxToken, zoom, sinceSecs, tick]);

  return data;
}
