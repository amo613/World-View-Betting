// Basemap + rendering helpers for the raw-MapLibre map shell (spec 0003 AC-5,
// 0005). We render with MapLibre GL natively — a GeoJSON source + a native paint
// layer per archetype — and use MapLibre's own globe projection for 3D, exactly
// the way osiris (our same-stack reference) does it. No deck.gl GlobeView (it
// crashed on getRadius/_nearZ), no key-gated CARTO tiles.
import type {
  CircleLayerSpecification,
  DataDrivenPropertyValueSpecification,
  FillLayerSpecification,
  LineLayerSpecification,
  Map as MapLibreMap,
  StyleImage,
  SymbolLayerSpecification,
} from "maplibre-gl";
import type { Feature, FeatureCollection, Point } from "geojson";
import type { MapLayerResponse } from "./aggregation";
import type { IconSpec } from "./icons";
import { quakeLabel } from "./pins";
import { LAYERS, type LayerConfig, type LayerId } from "./registry";

// OpenFreeMap dark: free, keyless, no watermark, no token (the engineer's choice
// over CARTO). Its own tiles/glyphs/sprite are all keyless too.
export const OPENFREEMAP_DARK = "https://tiles.openfreemap.org/styles/dark";

/** Images the dark style asks for that its sprite names otherwise or lacks (upstream
 * slips): the town and city dots say "circle-11" where the sprite, like OpenFreeMap's
 * own liberty style, has "circle_11"; the forest fill from zoom 10 wants a
 * "wood-pattern" the sprite does not carry. */
export const BASEMAP_IMAGE_ALIASES: Readonly<Record<string, string>> = { "circle-11": "circle_11" };
export const BASEMAP_IMAGES_ABSENT: ReadonlySet<string> = new Set(["wood-pattern"]);

/** MapLibre's missing style image resolver (`map.setMissingStyleImageResolver`): an
 * alias is copied from the sprite, an absent pattern becomes one transparent pixel
 * (drawn as before, minus the console warning); any other id stays missing, so
 * MapLibre still warns about it. */
export function resolveBasemapImage(map: Pick<MapLibreMap, "getImage" | "addImage">, id: string) {
  const alias = BASEMAP_IMAGE_ALIASES[id];
  const source: StyleImage | undefined = alias ? map.getImage(alias) : undefined;
  if (source?.data) {
    const { width, height, data } = source.data;
    map.addImage(id, { width, height, data }, { pixelRatio: source.pixelRatio, sdf: source.sdf });
  } else if (BASEMAP_IMAGES_ABSENT.has(id)) {
    map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
  }
}

export const EMPTY_FC: FeatureCollection = { type: "FeatureCollection", features: [] };

/** deck.gl-style RGBA (0..255) → a CSS rgba() string for MapLibre paint. */
export function rgba([r, g, b, a]: [number, number, number, number]): string {
  return `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
}

export const sourceIdFor = (id: string): string => `gev-src-${id}`;
export const layerIdFor = (id: string): string => `gev-lyr-${id}`;
export const iconNameFor = (id: string): string => `gev-icon-${id}`;

const rgbSolid = ([r, g, b]: [number, number, number, number]): string => `rgb(${r},${g},${b})`;

// Which canvas glyph each point/dense layer uses, and whether it rotates to a
// heading (planes, ships). Path/choropleth layers have no glyph.
export const LAYER_GLYPH: Partial<Record<LayerId, { glyph: string; rotates?: boolean }>> = {
  conflict: { glyph: "conflict" },
  quakes: { glyph: "quake" },
  fires: { glyph: "fire" },
  flights: { glyph: "plane", rotates: true },
  ships: { glyph: "ship", rotates: true },
  news: { glyph: "news" },
  chokepoints: { glyph: "diamond" },
  ports: { glyph: "anchor" },
  bases: { glyph: "shield" },
  nuclear: { glyph: "nuclear" },
  intel: { glyph: "eye" },
  cameras: { glyph: "camera" },
  volcanoes: { glyph: "volcano" },
  storms: { glyph: "storm" },
  cyclones: { glyph: "storm" },
  disasters: { glyph: "alert" },
  aurora: { glyph: "aurora" },
  power_prices: { glyph: "bolt" },
  launches: { glyph: "rocket" },
  outbreaks: { glyph: "virus" },
  sanctions: { glyph: "ban" },
  ground_stops: { glyph: "stop" },
  gps_jam: { glyph: "jam" },
  osint: { glyph: "bubble" },
  airquality: { glyph: "aqi" },
  satellites: { glyph: "satellite" },
  quotes: { glyph: "quote" },
};

/** GDACS alert colors (spec 0019 AC-4); green is the layer's own icon. */
export const ALERT_RGB: Record<"orange" | "red", string> = {
  orange: "rgb(251,146,60)",
  red: "rgb(239,68,68)",
};

/** Icon specs (name, glyph, solid color) for every glyph layer, for addImage,
 * plus the orange and red disaster alert variants. */
export function iconSpecs(): IconSpec[] {
  const specs: IconSpec[] = [];
  for (const config of LAYERS) {
    const g = LAYER_GLYPH[config.id];
    if (g)
      specs.push({ name: iconNameFor(config.id), glyph: g.glyph, color: rgbSolid(config.color) });
  }
  for (const [level, color] of Object.entries(ALERT_RGB))
    specs.push({ name: `${iconNameFor("disasters")}-${level}`, glyph: "alert", color });
  return specs;
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

// --- Graticule (spec 0003 AC-5): a faint lon/lat grid, the "ops console" feel ---
export function graticule(): FeatureCollection {
  const features: Feature[] = [];
  const line = (coordinates: [number, number][]): Feature => ({
    type: "Feature",
    properties: {},
    geometry: { type: "LineString", coordinates },
  });
  for (let lon = -180; lon <= 180; lon += 30) {
    const pts: [number, number][] = [];
    for (let lat = -80; lat <= 80; lat += 5) pts.push([lon, lat]);
    features.push(line(pts));
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const pts: [number, number][] = [];
    for (let lon = -180; lon <= 180; lon += 5) pts.push([lon, lat]);
    features.push(line(pts));
  }
  return { type: "FeatureCollection", features };
}

// --- Paint specs per archetype (data-driven, from the registry color) ---------

export function circlePaint(config: LayerConfig): CircleLayerSpecification["paint"] {
  // Dense layers arrive as bins (carrying `_count`) at low zoom and as points
  // when zoomed in; one circle layer handles both by scaling radius on `_count`
  // (a point has no `_count`, so it coalesces to the base size).
  const circleRadius = (
    config.archetype === "dense"
      ? ["interpolate", ["linear"], ["coalesce", ["get", "_count"], 1], 1, 4, 50, 14, 500, 26]
      : ["interpolate", ["linear"], ["zoom"], 1, 3, 8, 6]
  ) as DataDrivenPropertyValueSpecification<number>;
  return {
    "circle-color": rgba(config.color),
    "circle-radius": circleRadius,
    "circle-opacity": 0.85,
    "circle-stroke-color": "rgba(255,255,255,0.55)",
    "circle-stroke-width": 0.5,
  };
}

export function linePaint(config: LayerConfig): LineLayerSpecification["paint"] {
  const paint: LineLayerSpecification["paint"] = {
    "line-color": rgba(config.color),
    "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.8, 8, 2.4],
    "line-opacity": 0.85,
  };
  // Submarine cables and trade routes read as dashed conduits, not solid borders.
  if (config.id === "cables") paint["line-dasharray"] = [2, 2];
  if (config.id === "trade_routes") paint["line-dasharray"] = [4, 3];
  return paint;
}

/** A conflict point's scale by its deaths on a log scale (UCDP's verified events;
 * GDELT points carry no deaths and keep the base size). */
const DEATHS_SCALE = ["+", 1, ["*", 0.18, ["ln", ["+", 1, ["coalesce", ["get", "_deaths"], 0]]]]];

/** Symbol layout for a point/dense layer: its icon, sized by zoom (quakes by
 * magnitude, conflict events by deaths), rotated to the heading for planes and ships. */
export function symbolLayout(config: LayerConfig): SymbolLayerSpecification["layout"] {
  const g = LAYER_GLYPH[config.id];
  const size: DataDrivenPropertyValueSpecification<number> =
    config.id === "quakes"
      ? ([
          "interpolate",
          ["linear"],
          ["coalesce", ["get", "_mag"], 2.5],
          2.5,
          0.45,
          6,
          1.0,
          8,
          1.5,
        ] as unknown as DataDrivenPropertyValueSpecification<number>)
      : config.id === "aurora"
        ? ([
            "interpolate",
            ["linear"],
            ["coalesce", ["get", "_aurora"], 10],
            10,
            0.5,
            50,
            1.1,
            90,
            1.6,
          ] as unknown as DataDrivenPropertyValueSpecification<number>)
        : config.id === "cyclones"
          ? ([
              "+",
              0.6,
              ["*", 0.14, ["coalesce", ["get", "_cat"], 0]],
            ] as unknown as DataDrivenPropertyValueSpecification<number>)
          : config.id === "disasters"
            ? ([
                "match",
                ["get", "_alert"],
                "red",
                1.0,
                "orange",
                0.8,
                0.55,
              ] as unknown as DataDrivenPropertyValueSpecification<number>)
            : config.id === "conflict"
              ? ([
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  2,
                  ["*", 0.45, DEATHS_SCALE],
                  6,
                  ["*", 0.7, DEATHS_SCALE],
                  12,
                  ["*", 1.0, DEATHS_SCALE],
                ] as unknown as DataDrivenPropertyValueSpecification<number>)
              : ([
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  2,
                  0.45,
                  6,
                  0.7,
                  12,
                  1.0,
                ] as unknown as DataDrivenPropertyValueSpecification<number>);
  const layout: SymbolLayerSpecification["layout"] = {
    "icon-image":
      config.id === "disasters"
        ? ([
            "match",
            ["get", "_alert"],
            "red",
            `${iconNameFor("disasters")}-red`,
            "orange",
            `${iconNameFor("disasters")}-orange`,
            iconNameFor("disasters"),
          ] as unknown as DataDrivenPropertyValueSpecification<string>)
        : iconNameFor(config.id),
    "icon-allow-overlap": true,
    "icon-ignore-placement": true,
    "icon-size": size,
  };
  if (g?.rotates) {
    layout["icon-rotate"] = [
      "coalesce",
      ["get", "_rotate"],
      0,
    ] as unknown as DataDrivenPropertyValueSpecification<number>;
    layout["icon-rotation-alignment"] = "map";
  }
  return layout;
}

/** Circle paint for the aggregated bins of a dense layer (size scales on count). */
export function binPaint(config: LayerConfig): CircleLayerSpecification["paint"] {
  return {
    "circle-color": rgba(config.color),
    "circle-radius": [
      "interpolate",
      ["linear"],
      ["coalesce", ["get", "_count"], 1],
      1,
      5,
      50,
      16,
      500,
      30,
    ] as DataDrivenPropertyValueSpecification<number>,
    "circle-opacity": 0.55,
    "circle-stroke-color": rgba(config.color),
    "circle-stroke-width": 1,
  };
}

export function choroplethPaint(): FillLayerSpecification["paint"] {
  // Fill by the joined instability score (0..100) via a color ramp; countries
  // with no score render transparent. `_score` is set on each feature at join.
  return {
    "fill-color": [
      "interpolate",
      ["linear"],
      ["coalesce", ["get", "_score"], -1],
      -1,
      "rgba(0,0,0,0)",
      0,
      "rgba(63,178,127,0.35)",
      40,
      "rgba(245,166,35,0.4)",
      70,
      "rgba(229,83,75,0.5)",
      100,
      "rgba(180,20,20,0.65)",
    ],
    "fill-outline-color": "rgba(148,163,184,0.25)",
  };
}

// --- Dynamic response → GeoJSON (point/bin archetypes) ------------------------

/** Convert a /api/map/[layer] response into a point FeatureCollection, carrying
 * the click metadata (name, bin flag, count, and the flat meta map) as feature
 * properties so a click can rebuild the event without a second request. */
export function responseToFeatureCollection(res: MapLayerResponse): FeatureCollection<Point> {
  const features: Feature<Point>[] = [];
  if (res.aggregated) {
    for (const b of res.bins) {
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [b.longitude, b.latitude] },
        properties: { _layer: res.layer, _bin: 1, _count: b.count, _name: `${b.count} events` },
      });
    }
  } else {
    for (const p of res.points) {
      const meta = p.meta ?? {};
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [p.longitude, p.latitude] },
        properties: {
          _layer: res.layer,
          _bin: 0,
          _name: p.name,
          _binding: p.bindingKey ?? null,
          _observedAt: p.observedAt,
          _meta: p.meta ? JSON.stringify(p.meta) : null,
          // Numeric fields promoted for data-driven paint/rotation/animation.
          _rotate: num(meta.headingDeg) ?? num(meta.courseDeg) ?? 0,
          _mag: num(meta.mag) ?? num(meta.magnitude) ?? 0,
          _label:
            res.layer === "quakes"
              ? quakeLabel(
                  num(meta.mag) ?? null,
                  typeof meta.place === "string" ? meta.place : null,
                )
              : null,
          _speed: num(meta.speedKts) ?? 0,
          _deaths: num(meta.deaths_best) ?? 0,
          _aurora: num(meta.aurora_pct) ?? 0,
          _cat: num(meta.category) ?? 0,
          _alert: typeof meta.alert === "string" ? meta.alert : null,
        },
      });
    }
  }
  return { type: "FeatureCollection", features };
}
