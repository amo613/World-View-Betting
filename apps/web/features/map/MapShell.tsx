"use client";
// The map shell (spec 0003 AC-5, spec 0005): a raw MapLibre GL map with a keyless
// OpenFreeMap dark basemap, native globe projection for 3D and mercator for 2D,
// and a distinct rendering per layer — canvas-drawn icons (planes, ships, quakes,
// fires, conflict, news, cameras, infrastructure glyphs), dashed cable/route lines,
// a country choropleth, and aggregated bins for dense layers. Planes and ships are
// dead-reckoned between refreshes so they visibly move. Mirrors osiris (our
// same-stack reference): no deck.gl GlobeView (it threw), no key-gated CARTO tiles.
import { useT } from "@/features/i18n/useT";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap, MapGeoJSONFeature, MapMouseEvent } from "maplibre-gl";
import type { Feature, FeatureCollection, LineString, Point } from "geojson";
import { isoOfFeature } from "@gev/domain/geo";
import "maplibre-gl/dist/maplibre-gl.css";

// Load MapLibre's tile-parser worker from a self-hosted static file (copied into
// public/vendor/maplibre/<version>/), exactly as osiris does. MapLibre 6 otherwise
// builds the worker URL from `import.meta.url`, which webpack/Next serves as a
// 404 HTML page → "Failed to load module script: non-JavaScript MIME type" → no
// tiles parse → a black map. setWorkerUrl overrides that with a real URL.
let workerUrlSet = false;
function ensureMaplibreWorker(): void {
  if (workerUrlSet) return;
  try {
    maplibregl.setWorkerUrl(`/vendor/maplibre/${maplibregl.getVersion()}/maplibre-gl-worker.mjs`);
    workerUrlSet = true;
  } catch {
    /* older API without setWorkerUrl: fall back to the bundled worker */
  }
}
import { Reticle } from "@/components/hud/Reticle";
import {
  EMPTY_FC,
  OPENFREEMAP_DARK,
  binPaint,
  choroplethPaint,
  graticule,
  iconSpecs,
  layerIdFor,
  linePaint,
  resolveBasemapImage,
  responseToFeatureCollection,
  sourceIdFor,
  symbolLayout,
} from "./basemap";
import { registerMapIcons } from "./icons";
import { cardMaxHeight, popupAnchor, resolveClick, type CountryHit } from "./click";
import { cardFields } from "./card-fields";
import { pinFeatures } from "./pins";
import { nightPolygon } from "./terminator";
import type { MapView } from "./url-state";
import { resolveFusion, type ClickedFeature } from "./fusion";
import { MapCard } from "./MapCard";
import type { Shape } from "@/features/alerts/validate";
import type { EventPreset } from "@/features/market-create/presets";
import type { MarketDraftSubmission } from "@/features/market-create/types";
import { GeoSearchBox } from "./GeoSearchBox";
import type { GeocodeResult } from "./geocode";
import type { LinkableMarket } from "./linking";
import type { BBox } from "./query";
import { LAYERS, layerById, type LayerId } from "./registry";
import { TRAIL_MINUTES } from "./track";
import { attachTileRetry, tileOf } from "./tile-retry";
import type { LayerFreshness } from "./aggregation";
import { ommFromMeta, propagateOmm } from "./satellites-client";
import {
  EVENT_LAYERS,
  PLAYBACK_SECS,
  WINDOW_SECS,
  historySecs,
  timeFilter,
  type TimeWindow,
} from "./timeline";
import { useLiveLayerData } from "./useLiveLayerData";
import { INSTABILITY_REFRESH_MS, refreshTicks } from "./refresh";
import {
  flyToDurationMs,
  globeZoomForHeight,
  prefersReducedMotion,
  zoomForBinExpand,
} from "./viewport";
import { backgroundFetch } from "@/features/protection/backoff";

const INITIAL = { center: [20, 25] as [number, number], zoom: 1.6 };
// The always on country hit layer (spec 0016 click model child): transparent fill
// below every data layer; a click with no data feature under it opens the brief.
const COUNTRIES_SRC = "gev-countries";
const COUNTRIES_HIT = "gev-countries-hit";
const TRACK_SRC = "gev-track";
const TRACK_LYR = "gev-track-lyr";
// Market pins (the UI overhaul): a dot colored by how the market resolves, with its
// chance and a short question beside it; strong quakes get a text label.
const PINS_SRC = "gev-pins";
const PINS_LYR = "gev-pins-lyr";
const PINS_LBL = "gev-pins-lbl";
const QUAKE_LBL = "gev-quake-lbl";
const NIGHT_SRC = "gev-night";
const NIGHT_LYR = "gev-night-lyr";
const LABEL_FONT = ["Noto Sans Regular"];
const ORBIT_MINUTES = 90;
const MOVING = new Set<LayerId>(["flights", "ships", "satellites"]); // planes and ships dead-reckoned, satellites propagated (SGP4)
const KNOTS_TO_MS = 0.514444;
const M_PER_DEG = 111_320;

interface MapShellProps {
  mode: "2d" | "3d";
  active: Set<LayerId>;
  /** An empty map click: clears the selection (and closes any card). */
  onSelect: (name: string | null) => void;
  /** A country click (spec 0016 AC-14): the only map click that opens the side panel. */
  onCountry?: (country: CountryHit) => void;
  markets?: readonly LinkableMarket[];
  /** Per layer ingest freshness from the layer responses (spec 0016 AC-7 stale badges). */
  onFreshness?: (freshness: Partial<Record<LayerId, LayerFreshness>>) => void;
  /** Rows in view per layer (the layer response length), for the rail's counts. */
  onCounts?: (counts: Partial<Record<LayerId, number>>) => void;
  // Card actions (spec 0016 AC-15).
  onOpenMarket?: (marketId: string) => void;
  onCreateMarket?: (submission: MarketDraftSubmission) => void;
  onRadio?: (lat: number, lon: number, label: string) => void;
  /** A resolvable feed's point opens its event template (spec 0019 AC-18). */
  onCreateEvent?: (preset: EventPreset) => void;
  /** Watch an area (spec 0019 AC-25): the view as a rectangle, or a circle at a point. */
  onWatchArea?: (shape: Shape) => void;
  /** Fly here whenever `key` changes (the market popup's "On the map"). */
  focus?: { lat: number; lon: number; key: number } | null;
  /** Pixels the left HUD covers on wide screens; the readouts sit beside it. */
  leftInset?: number;
  /** Where the map opens (a shared link's view, spec 0019 AC-6). */
  initialView?: MapView | null;
  /** The view after each move, for the shareable URL. */
  onView?: (view: MapView) => void;
  /** Shade the night side (spec 0019 AC-7). */
  dayNight?: boolean;
  /** Event layers' time window (spec 0019 AC-31). */
  timeWindow?: TimeWindow;
  /** Playback (spec 0019 AC-27): the moment shown, unix seconds; null when live. */
  playhead?: number | null;
  /** Stacked above the view buttons in the bottom right corner (the legend), so the
   * two never overlap. */
  corner?: ReactNode;
}

/** What the pointer is over: a layer feature or a market pin, at screen x, y. */
type Hover =
  | { x: number; y: number; kind: "feature"; feature: ClickedFeature }
  | { x: number; y: number; kind: "pin"; title: string; chance: string; mode: number };

const binLayerIdFor = (id: string): string => `${layerIdFor(id)}-bin`;
// The choropleth is a paint layer only; the country hit layer owns the click.
const INTERACTIVE_LAYER_IDS = LAYERS.filter((l) => l.archetype !== "choropleth").flatMap((l) => [
  layerIdFor(l.id),
  binLayerIdFor(l.id),
]);

interface CardState {
  feature: ClickedFeature;
  linked: LinkableMarket[];
  /** The room between the HUD bars on the card's side of its point (px). */
  maxHeight: number;
}

/** The next `minutes` of a satellite's orbit from its element set, one point a minute. */
function orbitTrack(
  meta: Record<string, string | number | null> | undefined,
  from: number,
  minutes: number,
): Feature<LineString> | null {
  const omm = ommFromMeta(meta);
  const coords: [number, number][] = [];
  for (let m = 0; m <= minutes; m += 1) {
    const pos = propagateOmm(omm, new Date(from + m * 60_000));
    if (!pos) return null;
    // Break the line at the antimeridian instead of drawing across the world.
    const prev = coords[coords.length - 1];
    if (prev && Math.abs(prev[0] - pos.longitude) > 180) break;
    coords.push([pos.longitude, pos.latitude]);
  }
  return coords.length > 1
    ? { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} }
    : null;
}

function attributionsFor(active: Set<LayerId>): string[] {
  const seen = new Set<string>();
  for (const l of LAYERS)
    if (active.has(l.id) && l.source.attribution) seen.add(l.source.attribution);
  return Array.from(seen);
}

function parseMeta(raw: unknown): Record<string, string | number | null> | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    return JSON.parse(raw) as Record<string, string | number | null>;
  } catch {
    return undefined;
  }
}

function toClicked(
  feature: MapGeoJSONFeature,
  fallback: { lon: number; lat: number },
): ClickedFeature | null {
  const layerRaw = feature.layer.id.replace(/^gev-lyr-/, "").replace(/-bin$/, "");
  const config = layerById(layerRaw as LayerId);
  if (!config) return null;
  const props = feature.properties ?? {};
  let lon = fallback.lon;
  let lat = fallback.lat;
  if (feature.geometry.type === "Point") {
    const c = feature.geometry.coordinates;
    if (typeof c[0] === "number" && typeof c[1] === "number") [lon, lat] = c as [number, number];
  }
  const isBin = props._bin === 1 || props._bin === "1";
  const name =
    (typeof props._name === "string" && props._name) ||
    (typeof props.name === "string" && props.name) ||
    config.label;
  return {
    layerId: config.id,
    name,
    longitude: lon,
    latitude: lat,
    isBin,
    binCount: typeof props._count === "number" ? props._count : undefined,
    bindingKey: typeof props._binding === "string" ? props._binding : undefined,
    observedAt: typeof props._observedAt === "number" ? props._observedAt : undefined,
    meta: parseMeta(props._meta),
  };
}

/** A satellite feature at `at`: SGP4 from the element set in its meta (spec 0016);
 * the meta gains alt_km and speed_km_s for the card. Unpropagatable sets keep the
 * stored position. */
function propagateSatellite(base: Feature<Point>, at: Date): Feature<Point> {
  const p = base.properties ?? {};
  const meta = parseMeta(p._meta);
  const pos = propagateOmm(ommFromMeta(meta), at);
  if (!pos) return base;
  const nextMeta = { ...(meta ?? {}), alt_km: pos.altKm, speed_km_s: pos.speedKmS };
  return {
    ...base,
    geometry: { type: "Point", coordinates: [pos.longitude, pos.latitude] },
    properties: { ...p, _meta: JSON.stringify(nextMeta) },
  };
}

/** Move a cached base feature forward to `now`: satellites by SGP4, planes and ships by speed and heading. */
function advance(id: LayerId, base: Feature<Point>, now: number, t0: number): Feature<Point> {
  return id === "satellites"
    ? propagateSatellite(base, new Date(now))
    : deadReckon(base, (now - t0) / 1000);
}

/** Advance a moving feature's position by speed·heading over `dt` seconds. */
function deadReckon(base: Feature<Point>, dt: number): Feature<Point> {
  const p = base.properties ?? {};
  const speed = typeof p._speed === "number" ? p._speed * KNOTS_TO_MS : 0;
  if (speed <= 0) return base;
  const hdg = ((typeof p._rotate === "number" ? p._rotate : 0) * Math.PI) / 180;
  const [lon, lat] = base.geometry.coordinates as [number, number];
  const dNorth = (speed * dt * Math.cos(hdg)) / M_PER_DEG;
  const dEast = (speed * dt * Math.sin(hdg)) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180) || 1);
  return { ...base, geometry: { type: "Point", coordinates: [lon + dEast, lat + dNorth] } };
}

/** A thin atmosphere glow and a dark sky around the globe (spec 0016 UI direction). */
function applyAtmosphere(map: MapLibreMap): void {
  try {
    map.setSky({
      "sky-color": "#0b0e14",
      "horizon-color": "#1a2436",
      "fog-color": "#0b0e14",
      "sky-horizon-blend": 0.6,
      "horizon-fog-blend": 0.8,
      "fog-ground-blend": 0.9,
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.9, 6, 0.4, 10, 0],
    });
  } catch {
    /* sky is a globe feature; ignore on styles/GPUs without it */
  }
}

function applyProjection(map: MapLibreMap, mode: "2d" | "3d"): void {
  // Globe is a v6 feature that can fail on some GPUs; fall back to mercator so the
  // map still renders flat rather than going black.
  try {
    map.setProjection({ type: mode === "3d" ? "globe" : "mercator" });
  } catch (e) {
    console.warn("[map] projection failed, using mercator:", (e as Error).message);
    try {
      map.setProjection({ type: "mercator" });
    } catch {
      /* ignore */
    }
  }
}

export function MapShell({
  mode,
  active,
  onSelect,
  onCountry,
  markets = [],
  onFreshness,
  onCounts,
  onOpenMarket,
  onCreateMarket,
  onRadio,
  onCreateEvent,
  onWatchArea,
  focus = null,
  leftInset = 0,
  initialView = null,
  onView,
  dayNight = true,
  timeWindow = "live",
  playhead = null,
  corner,
}: MapShellProps) {
  const { t } = useT();
  const viewRef = useRef(onView);
  viewRef.current = onView;
  const [hover, setHover] = useState<Hover | null>(null);
  const [coord, setCoord] = useState<{ lat: number | null; lon: number | null }>({
    lat: null,
    lon: null,
  });
  const [nearest, setNearest] = useState<string | null>(null);
  const [bbox, setBbox] = useState<BBox | null>(null);
  const [zoom, setZoom] = useState(INITIAL.zoom);
  // The map could not load (its style failed); tile failures never set this.
  const [mapError, setMapError] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const loadedRef = useRef(false);
  // The style's load as state too: the data effects below depend on it, so a layer
  // that is active at mount loads right after the map is ready (a ref alone never
  // re-runs an effect, which left the default layers empty until a toggle).
  const [loaded, setLoaded] = useState(false);
  const staticLoadedRef = useRef<Set<LayerId>>(new Set());
  const movingRef = useRef<Partial<Record<LayerId, { base: Feature<Point>[]; t0: number }>>>({});
  const clickState = useRef({ zoom, markets, onSelect, onCountry, onOpenMarket });
  clickState.current = { zoom, markets, onSelect, onCountry, onOpenMarket };

  // The one open card (spec 0016 AC-15a: at most one), its MapLibre popup and its track.
  const [card, setCard] = useState<CardState | null>(null);
  const [trackOn, setTrackOn] = useState(false);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const popupNodeRef = useRef<HTMLDivElement | null>(null);
  if (popupNodeRef.current === null && typeof document !== "undefined")
    popupNodeRef.current = document.createElement("div");
  const closeCard = useCallback(() => {
    setCard(null);
    setTrackOn(false);
  }, []);
  const openCard = useCallback((feature: ClickedFeature, point: { x: number; y: number }) => {
    const map = mapRef.current;
    if (!map || !popupNodeRef.current) return;
    const { markets: mk } = clickState.current;
    const fusion = resolveFusion(feature, mk);
    setTrackOn(false);
    popupRef.current?.remove();
    const canvas = map.getCanvas();
    const anchor = popupAnchor(point, { width: canvas.clientWidth, height: canvas.clientHeight });
    setCard({
      feature,
      linked: fusion?.linkedMarkets ?? [],
      maxHeight: cardMaxHeight(point, anchor, canvas.clientHeight),
    });
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      closeOnMove: false,
      anchor,
      offset: 14,
      maxWidth: "none",
      className: "gev-card",
    })
      .setLngLat([feature.longitude, feature.latitude])
      .setDOMContent(popupNodeRef.current)
      .addTo(map);
    popupRef.current = popup;
  }, []);
  // Remove the popup when the card closes.
  useEffect(() => {
    if (card) return;
    popupRef.current?.remove();
    popupRef.current = null;
  }, [card]);

  const liveData = useLiveLayerData(active, bbox, zoom, historySecs(timeWindow, playhead !== null));
  // Event layers show the chosen time range, or the day up to the playhead.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    const now = Math.floor(Date.now() / 1000);
    const from =
      playhead !== null
        ? now - PLAYBACK_SECS
        : timeWindow === "live"
          ? null
          : now - WINDOW_SECS[timeWindow];
    const filter = timeFilter(from, playhead);
    for (const id of EVENT_LAYERS) {
      if (map.getLayer(layerIdFor(id))) map.setFilter(layerIdFor(id), filter);
    }
  }, [loaded, timeWindow, playhead]);

  // Lift each layer's freshness (from its feed_jobs row) and its row count to the rail.
  useEffect(() => {
    const fresh: Partial<Record<LayerId, LayerFreshness>> = {};
    const counts: Partial<Record<LayerId, number>> = {};
    for (const [id, res] of Object.entries(liveData)) {
      if (!res) continue;
      if (res.freshness) fresh[id as LayerId] = res.freshness;
      counts[id as LayerId] = res.aggregated
        ? res.bins.reduce((s, b) => s + b.count, 0)
        : res.points.length;
    }
    onFreshness?.(fresh);
    onCounts?.(counts);
  }, [liveData, onFreshness, onCounts]);

  const flyTo = useCallback((longitude: number, latitude: number, targetZoom: number) => {
    const duration = flyToDurationMs(prefersReducedMotion());
    mapRef.current?.flyTo({
      center: [longitude, latitude],
      zoom: targetZoom,
      duration,
      essential: true,
    });
  }, []);

  const handleSearchSelect = useCallback(
    (result: GeocodeResult) => flyTo(result.longitude, result.latitude, Math.max(zoom, 8)),
    [flyTo, zoom],
  );

  const setData = useCallback((id: LayerId, fc: FeatureCollection) => {
    const src = mapRef.current?.getSource(sourceIdFor(id));
    if (src && "setData" in src) (src as { setData: (d: unknown) => void }).setData(fc);
  }, []);

  // --- Create the map once; mode is applied via setProjection, never a remount ---
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    ensureMaplibreWorker();
    // Full bleed globe (spec 0016 AC-18): the initial zoom makes the globe span
    // about ninety percent of the viewport height.
    const startZoom = globeZoomForHeight(containerRef.current.clientHeight || window.innerHeight);
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: OPENFREEMAP_DARK,
      center: initialView ? [initialView.lon, initialView.lat] : INITIAL.center,
      zoom: initialView?.zoom ?? startZoom,
      minZoom: 0.4,
      maxZoom: 18,
      maxPitch: 70,
      attributionControl: false,
    });
    mapRef.current = map;
    // A failed tile is retried (tile-retry.ts) and never shown; any other error is
    // logged, and only a map that has not loaded at all tells the user.
    const detachTileRetry = attachTileRetry(map);
    // The dark style's misnamed and absent sprite images (basemap.ts).
    map.setMissingStyleImageResolver((id) => resolveBasemapImage(map, id));
    map.on("error", (e) => {
      if (tileOf(e)) return;
      console.error("[map] error:", e.error ?? e);
      if (!loadedRef.current) setMapError(true);
    });

    // The container often sizes AFTER the map is constructed (flex + dynamic
    // import), which would leave the canvas 0×0 and blank; observe it and resize.
    const ro = new ResizeObserver(() => map.resize());
    if (containerRef.current) ro.observe(containerRef.current);

    const updateViewport = () => {
      const b = map.getBounds();
      setBbox({
        minLon: b.getWest(),
        minLat: b.getSouth(),
        maxLon: b.getEast(),
        maxLat: b.getNorth(),
      });
      setZoom(map.getZoom());
    };

    map.on("load", () => {
      loadedRef.current = true;
      setLoaded(true);
      setMapError(false);
      map.resize();
      applyProjection(map, mode);
      applyAtmosphere(map);
      registerMapIcons(map, iconSpecs());

      // The country hit layer sits below everything: always mounted, invisible.
      map.addSource(COUNTRIES_SRC, { type: "geojson", data: EMPTY_FC });
      map.addLayer({
        id: COUNTRIES_HIT,
        type: "fill",
        source: COUNTRIES_SRC,
        paint: { "fill-color": "#000000", "fill-opacity": 0 },
      });
      void fetch("/map/countries.geojson")
        .then((r) => (r.ok ? (r.json() as Promise<FeatureCollection>) : null))
        .then((geo) => {
          if (!geo) return;
          const tagged: FeatureCollection = {
            type: "FeatureCollection",
            features: geo.features.map((f) => {
              const p = f.properties ?? {};
              return {
                ...f,
                properties: {
                  _iso: isoOfFeature(p) ?? "",
                  _name:
                    (typeof p.NAME === "string" && p.NAME) ||
                    (typeof p.ADMIN === "string" && p.ADMIN) ||
                    "",
                },
              };
            }),
          };
          const src = map.getSource(COUNTRIES_SRC);
          if (src && "setData" in src) (src as { setData: (d: unknown) => void }).setData(tagged);
        })
        .catch(() => {});

      // The night side, below every data layer, refreshed each minute.
      map.addSource(NIGHT_SRC, { type: "geojson", data: nightPolygon(new Date()) });
      map.addLayer({
        id: NIGHT_LYR,
        type: "fill",
        source: NIGHT_SRC,
        layout: { visibility: dayNight ? "visible" : "none" },
        paint: { "fill-color": "#000000", "fill-opacity": 0.3 },
      });
      map.addSource("gev-graticule", { type: "geojson", data: graticule() });
      map.addLayer({
        id: "gev-graticule-lyr",
        type: "line",
        source: "gev-graticule",
        paint: { "line-color": "rgba(42,49,64,0.55)", "line-width": 0.5 },
      });
      // A card's track (a plane's last minutes, a satellite's next orbit).
      map.addSource(TRACK_SRC, { type: "geojson", data: EMPTY_FC });
      map.addLayer({
        id: TRACK_LYR,
        type: "line",
        source: TRACK_SRC,
        paint: {
          "line-color": "rgba(120,200,255,0.9)",
          "line-width": 1.5,
          "line-dasharray": [2, 1],
        },
      });

      for (const config of LAYERS) {
        map.addSource(sourceIdFor(config.id), { type: "geojson", data: EMPTY_FC });
        const visibility = active.has(config.id) ? "visible" : "none";
        const src = sourceIdFor(config.id);
        if (config.archetype === "path" || config.archetype === "arc") {
          map.addLayer({
            id: layerIdFor(config.id),
            type: "line",
            source: src,
            layout: { visibility },
            paint: linePaint(config),
          });
        } else if (config.archetype === "choropleth") {
          map.addLayer({
            id: layerIdFor(config.id),
            type: "fill",
            source: src,
            layout: { visibility },
            paint: choroplethPaint(),
          });
        } else {
          // point / dense: aggregated bins (circle) + individual features (icons).
          if (config.archetype === "dense") {
            map.addLayer({
              id: binLayerIdFor(config.id),
              type: "circle",
              source: src,
              filter: ["==", ["get", "_bin"], 1],
              layout: { visibility },
              paint: binPaint(config),
            });
          }
          map.addLayer({
            id: layerIdFor(config.id),
            type: "symbol",
            source: src,
            filter: ["!=", ["get", "_bin"], 1],
            layout: { visibility, ...symbolLayout(config) },
          });
        }
      }
      // Strong quakes carry their label; market pins sit above every layer.
      map.addLayer({
        id: QUAKE_LBL,
        type: "symbol",
        source: sourceIdFor("quakes"),
        filter: ["has", "_label"],
        layout: {
          visibility: active.has("quakes") ? "visible" : "none",
          "text-field": ["coalesce", ["get", "_label"], ""],
          "text-font": LABEL_FONT,
          "text-size": 11,
          "text-offset": [1.1, 0],
          "text-anchor": "left",
          "text-optional": true,
        },
        paint: { "text-color": "#e6e8ec", "text-halo-color": "#0b0e14", "text-halo-width": 1.5 },
      });
      map.addSource(PINS_SRC, { type: "geojson", data: EMPTY_FC });
      map.addLayer({
        id: PINS_LYR,
        type: "circle",
        source: PINS_SRC,
        // Sized by the pool, filled by the chance (red No, amber even, green Yes),
        // ringed by how it resolves (spec 0019 AC-10).
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            1,
            ["get", "_size"],
            6,
            ["*", 1.6, ["get", "_size"]],
          ],
          "circle-color": [
            "interpolate",
            ["linear"],
            ["get", "_chanceBps"],
            0,
            "#e5484d",
            5_000,
            "#f5a623",
            10_000,
            "#3fb27f",
          ],
          "circle-stroke-color": ["case", ["==", ["get", "_mode"], 1], "#b07ce8", "#4fc3f7"],
          "circle-stroke-width": 2.5,
        },
      });
      map.addLayer({
        id: PINS_LBL,
        type: "symbol",
        source: PINS_SRC,
        minzoom: 3,
        layout: {
          "text-field": ["get", "_label"],
          "text-font": LABEL_FONT,
          "text-size": 11,
          "text-offset": [0.9, 0],
          "text-anchor": "left",
          "text-optional": true,
          "symbol-sort-key": ["get", "_rank"],
        },
        paint: { "text-color": "#e6e8ec", "text-halo-color": "#0b0e14", "text-halo-width": 1.5 },
      });
      updateViewport();
    });

    map.on("moveend", updateViewport);
    map.on("moveend", () => {
      const c = map.getCenter();
      const b = map.getBounds();
      viewRef.current?.({
        lon: c.lng,
        lat: c.lat,
        zoom: map.getZoom(),
        bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
      });
    });
    // Hover: the reticle names the nearest feature and a tooltip shows its key
    // numbers, once per animation frame however fast the pointer moves.
    let hoverFrame = 0;
    let lastMove: MapMouseEvent | null = null;
    const hoverAt = () => {
      hoverFrame = 0;
      const e = lastMove;
      if (!e) return;
      setCoord({ lat: e.lngLat.lat, lon: e.lngLat.lng });
      const pin = map.getLayer(PINS_LYR)
        ? map.queryRenderedFeatures(e.point, { layers: [PINS_LYR] })[0]
        : undefined;
      const near = pin
        ? []
        : map.queryRenderedFeatures(e.point, {
            layers: INTERACTIVE_LAYER_IDS.filter((id) => map.getLayer(id)),
          });
      const n = pin?.properties?._title ?? near[0]?.properties?._name ?? near[0]?.properties?.name;
      setNearest(typeof n === "string" ? n : null);
      map.getCanvas().style.cursor = pin || near[0] ? "pointer" : "";
      if (pin) {
        const p = pin.properties ?? {};
        setHover({
          x: e.point.x,
          y: e.point.y,
          kind: "pin",
          title: String(p._title ?? ""),
          chance: String(p._chance ?? ""),
          mode: Number(p._mode ?? 0),
        });
        return;
      }
      const f = near[0] ? toClicked(near[0], { lon: e.lngLat.lng, lat: e.lngLat.lat }) : null;
      setHover(f ? { x: e.point.x, y: e.point.y, kind: "feature", feature: f } : null);
    };
    map.on("mousemove", (e: MapMouseEvent) => {
      lastMove = e;
      if (!hoverFrame) hoverFrame = requestAnimationFrame(hoverAt);
    });
    map.on("mouseout", () => setHover(null));
    map.on("click", (e: MapMouseEvent) => {
      // A market pin opens its market before anything under it.
      const pin = map.getLayer(PINS_LYR)
        ? map.queryRenderedFeatures(e.point, { layers: [PINS_LYR] })[0]
        : undefined;
      const pinId = pin?.properties?._market;
      if (typeof pinId === "string" && clickState.current.onOpenMarket) {
        closeCard();
        clickState.current.onOpenMarket(pinId);
        return;
      }
      // The click model (spec 0016 AC-14, AC-15): a data feature first (card or bin
      // expand), else the country polygon (brief), else nothing (close).
      const feats = map.queryRenderedFeatures(e.point, {
        layers: INTERACTIVE_LAYER_IDS.filter((id) => map.getLayer(id)),
      });
      const clicked = feats.map((f) => toClicked(f, { lon: e.lngLat.lng, lat: e.lngLat.lat }));
      const hit = map.getLayer(COUNTRIES_HIT)
        ? map.queryRenderedFeatures(e.point, { layers: [COUNTRIES_HIT] })[0]
        : undefined;
      const iso = typeof hit?.properties?._iso === "string" ? hit.properties._iso : "";
      const country: CountryHit | null = iso
        ? { iso, name: typeof hit?.properties?._name === "string" ? hit.properties._name : iso }
        : null;
      const { zoom: z, onSelect: sel, onCountry: brief } = clickState.current;
      const action = resolveClick(clicked, country);
      switch (action.kind) {
        case "card":
          openCard(action.feature, e.point);
          return;
        case "expand": {
          closeCard();
          const config = layerById(action.feature.layerId);
          flyTo(
            action.feature.longitude,
            action.feature.latitude,
            config ? zoomForBinExpand(z, config) : z + 3,
          );
          return;
        }
        case "country":
          closeCard();
          brief?.(action.country);
          return;
        default:
          closeCard();
          sel(null);
      }
    });

    return () => {
      ro.disconnect();
      detachTileRetry();
      map.remove();
      mapRef.current = null;
      loadedRef.current = false;
      setLoaded(false);
      staticLoadedRef.current = new Set();
      movingRef.current = {};
    };
    // Mount once: the map instance lives for the component's lifetime.
  }, []);

  // Projection follows the 2D/3D toggle without recreating the map.
  useEffect(() => {
    const map = mapRef.current;
    if (map && loadedRef.current) applyProjection(map, mode);
  }, [mode]);

  // Layer visibility follows the active set (icon layer + its bin layer).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    for (const config of LAYERS) {
      const vis = active.has(config.id) ? "visible" : "none";
      for (const id of [layerIdFor(config.id), binLayerIdFor(config.id)]) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", vis);
      }
    }
    if (map.getLayer(QUAKE_LBL))
      map.setLayoutProperty(QUAKE_LBL, "visibility", active.has("quakes") ? "visible" : "none");
  }, [active, loaded]);

  // The night shade: shown or hidden, and moved along every minute.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    if (map.getLayer(NIGHT_LYR))
      map.setLayoutProperty(NIGHT_LYR, "visibility", dayNight ? "visible" : "none");
    if (!dayNight) return;
    const id = setInterval(() => {
      const src = map.getSource(NIGHT_SRC);
      if (src && "setData" in src)
        (src as { setData: (d: unknown) => void }).setData(nightPolygon(new Date()));
    }, 60_000);
    return () => clearInterval(id);
  }, [dayNight, loaded]);

  // The market pins follow the market list.
  useEffect(() => {
    const src = mapRef.current?.getSource(PINS_SRC);
    if (loaded && src && "setData" in src)
      (src as { setData: (d: unknown) => void }).setData(pinFeatures(markets));
  }, [markets, loaded]);

  // The left HUD covers part of the viewport: keep the globe centered in what stays free.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    const wide = window.matchMedia("(min-width: 768px)").matches;
    map.easeTo({
      padding: { left: wide ? leftInset : 0, top: 0, right: 0, bottom: 0 },
      duration: prefersReducedMotion() ? 0 : 300,
    });
  }, [leftInset, loaded]);

  // "On the map": fly to the market's place.
  useEffect(() => {
    if (focus && loaded) flyTo(focus.lon, focus.lat, Math.max(zoom, 5));
    // Only a new focus flies; the zoom at that moment is read, not watched.
  }, [focus?.key, loaded]);

  // Dynamic (point/dense) data → source updates; moving layers cache a base + t0.
  useEffect(() => {
    if (!mapRef.current || !loadedRef.current) return;
    for (const config of LAYERS) {
      if (config.source.kind !== "dynamic" || config.archetype === "choropleth") continue;
      const res = liveData[config.id];
      if (!res || typeof (res as { aggregated?: unknown }).aggregated !== "boolean") continue;
      let fc = responseToFeatureCollection(res);
      if (MOVING.has(config.id) && !res.aggregated) {
        const t0 = Date.now();
        movingRef.current[config.id] = { base: fc.features, t0 };
        // Satellites are stored as element sets: place them for now before the first tick.
        if (config.id === "satellites")
          fc = {
            type: "FeatureCollection",
            features: fc.features.map((f) => advance(config.id, f, t0, t0)),
          };
      } else {
        delete movingRef.current[config.id];
      }
      setData(config.id, fc);
    }
  }, [liveData, setData, loaded]);

  // Animate moving layers: re-project each cached base feature forward by elapsed
  // time so planes and ships glide between the ~10s refreshes (honors reduced motion).
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const timer = setInterval(() => {
      const now = Date.now();
      for (const id of MOVING) {
        const entry = movingRef.current[id];
        if (!entry || !active.has(id)) continue;
        setData(id, {
          type: "FeatureCollection",
          features: entry.base.map((f) => advance(id, f, now, entry.t0)),
        });
      }
    }, 1_000);
    return () => clearInterval(timer);
  }, [active, setData, loaded]);

  // Instability choropleth (spec 0005 AC-7): its own polygon-shaped endpoint,
  // fetched when the layer turns on and again every 15 minutes while it stays on
  // (the engine rebuilds the index on that cadence).
  const choroLoadedRef = useRef(false);
  const [choroTick, setChoroTick] = useState(0);
  const instabilityOn = active.has("instability");
  useEffect(() => {
    if (!instabilityOn) return;
    return refreshTicks(
      () => {
        choroLoadedRef.current = false;
        setChoroTick((t) => t + 1);
      },
      INSTABILITY_REFRESH_MS,
      document,
    );
  }, [instabilityOn]);
  useEffect(() => {
    if (!mapRef.current || !loadedRef.current) return;
    if (!active.has("instability") || choroLoadedRef.current) return;
    choroLoadedRef.current = true;
    void backgroundFetch("/api/map/instability")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { geojson?: FeatureCollection } | null) => {
        if (j?.geojson) setData("instability", j.geojson);
      })
      .catch(() => {
        choroLoadedRef.current = false;
      });
  }, [active, setData, loaded, choroTick]);

  // Static layers: fetch the bundled GeoJSON once when the layer first turns on.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    for (const config of LAYERS) {
      if (config.source.kind !== "static" || !config.source.file) continue;
      if (!active.has(config.id) || staticLoadedRef.current.has(config.id)) continue;
      staticLoadedRef.current.add(config.id);
      void fetch(config.source.file)
        .then((r) => (r.ok ? r.json() : null))
        .then((geo) => {
          if (geo) setData(config.id, geo as FeatureCollection);
        })
        .catch(() => staticLoadedRef.current.delete(config.id));
    }
  }, [active, setData, loaded]);

  // The card's track: a plane's stored positions, or a satellite's propagated orbit.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const src = map.getSource(TRACK_SRC) as { setData: (d: unknown) => void } | undefined;
    if (!src) return;
    if (!card || !trackOn) {
      src.setData(EMPTY_FC);
      return;
    }
    const f = card.feature;
    if (f.layerId === "satellites") {
      const line = orbitTrack(f.meta, Date.now(), ORBIT_MINUTES);
      src.setData(line ? { type: "FeatureCollection", features: [line] } : EMPTY_FC);
      return;
    }
    const key = typeof f.meta?._key === "string" ? f.meta._key : null;
    if (!key) return;
    let ok = true;
    backgroundFetch(
      `/api/map/${f.layerId}/${encodeURIComponent(key)}/track?minutes=${TRAIL_MINUTES}`,
      {
        cache: "no-store",
      },
    )
      .then((r) =>
        r.ok ? (r.json() as Promise<{ points: { longitude: number; latitude: number }[] }>) : null,
      )
      .then((j) => {
        if (!ok || !j || j.points.length < 2) return;
        const line: Feature<LineString> = {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              ...j.points.map((p) => [p.longitude, p.latitude] as [number, number]),
              [f.longitude, f.latitude],
            ],
          },
          properties: {},
        };
        src.setData({ type: "FeatureCollection", features: [line] });
      })
      .catch(() => {});
    return () => {
      ok = false;
    };
  }, [card, trackOn]);

  const attributions = attributionsFor(active);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="absolute inset-0 h-full w-full" />
      {card &&
        popupNodeRef.current &&
        createPortal(
          <MapCard
            feature={card.feature}
            maxHeight={card.maxHeight}
            linkedMarkets={card.linked}
            trackOn={trackOn}
            onToggleTrack={setTrackOn}
            onClose={closeCard}
            onOpenMarket={(id) => onOpenMarket?.(id)}
            onCreateMarket={(sub) => onCreateMarket?.(sub)}
            onRadio={(lat, lon, label) => onRadio?.(lat, lon, label)}
            onCreateEvent={onCreateEvent}
            onWatchPoint={
              onWatchArea
                ? (lat, lon) => onWatchArea({ kind: "circle", center: [lon, lat], radius_km: 300 })
                : undefined
            }
          />,
          popupNodeRef.current,
        )}
      {mapError && (
        <div
          role="alert"
          className="hud-surface absolute left-1/2 top-12 z-20 flex -translate-x-1/2 items-center gap-3 rounded-control px-3 py-1.5 font-data text-[12px] text-no"
        >
          {t("map.loadFailed")}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="text-primary hover:underline"
          >
            {t("error.reload")}
          </button>
        </div>
      )}
      {hover && !(hover.kind === "feature" && card && sameFeature(hover.feature, card.feature)) && (
        <HoverTip hover={hover} />
      )}
      <div
        className="pointer-events-none absolute bottom-10 left-2 z-10 flex flex-col items-start gap-1.5 md:left-[var(--hud-left)]"
        style={{ ["--hud-left" as string]: `${leftInset + 16}px` }}
      >
        <Reticle lat={coord.lat} lon={coord.lon} nearest={nearest} />
        {attributions.length > 0 && (
          <div className="hud-surface pointer-events-none max-w-[60vw] truncate rounded-control px-2 py-1 font-data text-[10px] uppercase tracking-wider text-content-faint">
            {attributions.join(" · ")}
          </div>
        )}
      </div>
      <GeoSearchBox onSelect={handleSearchSelect} />
      <div className="pointer-events-none absolute bottom-10 right-2 z-10 flex flex-col items-end gap-1.5">
        {corner}
        <div className="flex gap-1.5">
          {onWatchArea && (
            <button
              type="button"
              onClick={() => {
                const b = mapRef.current?.getBounds();
                if (!b) return;
                const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
                onWatchArea({
                  kind: "rect",
                  bbox: [
                    clamp(b.getWest(), -180, 180),
                    clamp(b.getSouth(), -89, 89),
                    clamp(b.getEast(), -180, 180),
                    clamp(b.getNorth(), -89, 89),
                  ],
                });
              }}
              className="hud-surface pointer-events-auto whitespace-nowrap rounded-control px-2 py-1 font-data text-[11px] text-content-muted hover:text-content"
            >
              {t("map.watchView")}
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              mapRef.current?.flyTo({
                center: INITIAL.center,
                zoom: globeZoomForHeight(containerRef.current?.clientHeight ?? window.innerHeight),
                essential: true,
                duration: flyToDurationMs(prefersReducedMotion()),
              })
            }
            className="hud-surface pointer-events-auto whitespace-nowrap rounded-control px-2 py-1 font-data text-[11px] text-content-muted hover:text-content"
          >
            {t("map.resetView")}
          </button>
        </div>
      </div>
    </div>
  );
}

const tipAge = (ts: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 90) return "just now";
  if (s < 3_600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${Math.floor(s / 3_600)} h`;
  return `${Math.floor(s / 86_400)} d`;
};

/** The hover tooltip: a feature's layer, age, name and first three fields, or a
 * market pin's question and chance. It never takes the pointer. */
/** The same map feature (its layer and row key): its open card already says it all. */
const sameFeature = (a: ClickedFeature, b: ClickedFeature) =>
  a.layerId === b.layerId && a.meta?._key !== undefined && a.meta._key === b.meta?._key;

function HoverTip({ hover }: { hover: Hover }) {
  const style = { left: hover.x + 14, top: hover.y + 14 };
  if (hover.kind === "pin")
    return (
      <div
        role="tooltip"
        style={style}
        className="pointer-events-none absolute z-20 flex w-60 flex-col gap-1 rounded-panel border border-hairline bg-surface-raised px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
      >
        <span
          className={`font-data text-[10px] font-semibold uppercase tracking-[0.08em] ${hover.mode === 1 ? "text-viz-3" : "text-viz-1"}`}
        >
          Market · {hover.mode === 1 ? "optimistic" : "data"}
        </span>
        <span className="line-clamp-2 text-[13px] font-medium leading-snug text-content">
          {hover.title}
        </span>
        <span className="font-data text-[12px] text-content-muted">
          {hover.chance ? `${hover.chance} · ` : ""}click to trade
        </span>
      </div>
    );
  const f = hover.feature;
  const config = layerById(f.layerId);
  const fields = f.isBin ? [] : cardFields(f.layerId, f.meta).slice(0, 3);
  return (
    <div
      role="tooltip"
      style={style}
      className="pointer-events-none absolute z-20 flex w-60 flex-col gap-1.5 rounded-panel border border-hairline bg-surface-raised px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
    >
      <span className="flex items-center justify-between font-data text-[10px] uppercase tracking-[0.08em]">
        <span
          style={{
            color: config ? `rgb(${config.color.slice(0, 3).join(",")})` : undefined,
          }}
        >
          {config?.label ?? f.layerId}
        </span>
        {f.observedAt ? <span className="text-content-faint">{tipAge(f.observedAt)}</span> : null}
      </span>
      <span className="line-clamp-2 text-[13px] font-semibold leading-snug text-content">
        {f.isBin ? `${f.binCount ?? ""} events here` : f.name}
      </span>
      {fields.length > 0 && (
        <span className="grid grid-cols-3 gap-1.5">
          {fields.map((x) => (
            <span key={x.key} className="flex min-w-0 flex-col">
              <span className="font-data text-[9px] uppercase tracking-[0.08em] text-content-faint">
                {x.label}
              </span>
              <span className="truncate font-data text-[12px] font-semibold text-content">
                {x.value}
              </span>
            </span>
          ))}
        </span>
      )}
      <span className="text-[11px] text-content-faint">
        {f.isBin ? "click to zoom in" : "click for details"}
      </span>
    </div>
  );
}
