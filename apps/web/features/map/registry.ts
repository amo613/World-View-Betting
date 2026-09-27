// The config driven layer registry (spec 0005 AC-1, AC-2). The whole v1 taxonomy
// lives here as data: a new layer is an entry naming an archetype plus a source,
// never new plumbing. This module is pure (no deck.gl) so the taxonomy and its
// rules are unit tested; archetypes.ts turns an entry plus data into a deck.gl
// layer. `status: "pending"` layers are config entries that light up once spec
// 0007 feeds them.
export type Archetype = "point" | "path" | "arc" | "choropleth" | "dense";
export type SourceKind = "static" | "dynamic";

export type LayerId =
  | "conflict"
  | "quakes"
  | "fires"
  | "flights"
  | "ships"
  | "news"
  | "instability"
  | "cables"
  | "pipelines"
  | "chokepoints"
  | "trade_routes"
  | "ports"
  | "bases"
  | "nuclear"
  | "intel"
  | "cameras"
  | "volcanoes"
  | "storms"
  | "cyclones"
  | "disasters"
  | "aurora"
  | "power_prices"
  | "launches"
  | "outbreaks"
  | "sanctions"
  | "ground_stops"
  | "gps_jam"
  | "osint"
  | "airquality"
  | "satellites"
  | "quotes";

export interface LayerSource {
  kind: SourceKind;
  /** dynamic: the map API endpoint, e.g. "/api/map/conflict". */
  endpoint?: string;
  /** static: the bundled dataset path under /public. */
  file?: string;
  attribution?: string;
}

export interface AggregationRule {
  /** Aggregate server side below this zoom (dense archetype). */
  switchZoomBelow?: number;
  /** Or aggregate once the visible count exceeds this. */
  switchCountOver?: number;
}

export interface LayerConfig {
  id: LayerId;
  label: string;
  archetype: Archetype;
  source: LayerSource;
  /** Base color as RGBA (deck.gl wants 0..255 channels). */
  color: [number, number, number, number];
  /** [minZoom, maxZoom] the layer renders in. */
  zoom: [number, number];
  aggregation?: AggregationRule;
  /** Max individual features drawn before aggregation is forced (spec 0003 budget). */
  pointCap: number;
  /** Dynamic layers: the live time window in seconds for chunk pruning. */
  liveWindowSecs?: number;
  /** Market linking radius in meters for click to markets (ST_DWithin). */
  linkRadiusM?: number;
  defaultOn: boolean;
  /** "live" renders with real data now; "pending" waits on spec 0007. */
  status: "live" | "pending";
  /** Not offered in the layer rail (its data has its own section, e.g. prices). */
  hidden?: boolean;
}

const AMBER: [number, number, number, number] = [245, 166, 35, 220];
const RED: [number, number, number, number] = [229, 72, 77, 220];
const CYAN: [number, number, number, number] = [56, 189, 248, 200];
const GREEN: [number, number, number, number] = [52, 199, 89, 200];
const VIOLET: [number, number, number, number] = [167, 139, 250, 200];
const SLATE: [number, number, number, number] = [148, 163, 184, 180];
const ORANGE: [number, number, number, number] = [251, 146, 60, 230];
const MAGENTA: [number, number, number, number] = [217, 70, 239, 210];

export const LAYERS: LayerConfig[] = [
  // --- Dynamic, live now (fed by the core loop) ---
  {
    id: "conflict",
    label: "Conflict events",
    archetype: "dense",
    source: { kind: "dynamic", endpoint: "/api/map/conflict", attribution: "GDELT Project" },
    color: AMBER,
    zoom: [0, 20],
    aggregation: { switchZoomBelow: 4, switchCountOver: 2_000 },
    pointCap: 5_000,
    liveWindowSecs: 24 * 3_600,
    linkRadiusM: 50_000,
    defaultOn: true,
    status: "live",
  },
  // --- Dynamic, pending spec 0007 feeds ---
  {
    id: "quakes",
    label: "Earthquakes",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/quakes", attribution: "USGS" },
    color: RED,
    zoom: [0, 20],
    pointCap: 3_000,
    liveWindowSecs: 24 * 3_600,
    linkRadiusM: 100_000,
    defaultOn: true,
    status: "live",
  },
  {
    id: "fires",
    label: "Wildfires",
    archetype: "dense",
    source: { kind: "dynamic", endpoint: "/api/map/fires", attribution: "NASA FIRMS" },
    color: AMBER,
    zoom: [0, 20],
    aggregation: { switchZoomBelow: 5, switchCountOver: 3_000 },
    pointCap: 6_000,
    liveWindowSecs: 24 * 3_600,
    linkRadiusM: 50_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "flights",
    label: "Flights (live)",
    archetype: "dense",
    source: { kind: "dynamic", endpoint: "/api/map/flights", attribution: "adsb.lol" },
    color: CYAN,
    zoom: [0, 20],
    // Render planes as planes from further out (bin only very wide views or truly
    // dense counts), so flights aren't hidden until you zoom in close.
    aggregation: { switchZoomBelow: 3, switchCountOver: 6_000 },
    pointCap: 8_000,
    liveWindowSecs: 300,
    defaultOn: false,
    status: "live",
  },
  {
    id: "ships",
    label: "Ships and tankers",
    archetype: "dense",
    source: { kind: "dynamic", endpoint: "/api/map/ships", attribution: "AISStream" },
    color: CYAN,
    zoom: [0, 20],
    aggregation: { switchZoomBelow: 6, switchCountOver: 4_000 },
    pointCap: 8_000,
    liveWindowSecs: 1_800,
    defaultOn: false,
    status: "live",
  },
  {
    id: "news",
    label: "News markers",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/news", attribution: "GDELT" },
    color: VIOLET,
    zoom: [0, 20],
    pointCap: 2_000,
    liveWindowSecs: 12 * 3_600,
    linkRadiusM: 75_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "instability",
    label: "Country instability",
    archetype: "choropleth",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/instability",
      attribution: "GEV instability index (UCDP, GDELT, Jev ratings, USGS, FIRMS)",
    },
    color: RED,
    zoom: [0, 20],
    pointCap: 300,
    defaultOn: false,
    status: "live",
  },
  // --- Static, live now (bundled datasets) ---
  {
    id: "cables",
    label: "Submarine cables",
    archetype: "path",
    source: {
      kind: "static",
      file: "/map/cables.geojson",
      attribution: "TeleGeography (CC BY-NC-SA)",
    },
    color: CYAN,
    zoom: [0, 20],
    pointCap: 2_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "pipelines",
    label: "Pipelines",
    archetype: "path",
    source: { kind: "static", file: "/map/pipelines.geojson", attribution: "OpenStreetMap" },
    color: GREEN,
    zoom: [0, 20],
    pointCap: 2_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "trade_routes",
    label: "Trade routes",
    archetype: "arc",
    source: { kind: "static", file: "/map/trade_routes.geojson", attribution: "GEV" },
    color: AMBER,
    zoom: [0, 20],
    pointCap: 1_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "chokepoints",
    label: "Chokepoints",
    archetype: "point",
    source: { kind: "static", file: "/map/chokepoints.geojson", attribution: "GEV" },
    color: AMBER,
    zoom: [0, 20],
    pointCap: 100,
    linkRadiusM: 150_000,
    defaultOn: true,
    status: "live",
  },
  {
    id: "ports",
    label: "Ports",
    archetype: "point",
    source: { kind: "static", file: "/map/ports.geojson", attribution: "World Port Index" },
    color: SLATE,
    zoom: [3, 20],
    pointCap: 4_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "bases",
    label: "Military bases",
    archetype: "point",
    source: { kind: "static", file: "/map/bases.geojson", attribution: "GEV" },
    color: RED,
    zoom: [2, 20],
    pointCap: 2_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "nuclear",
    label: "Nuclear sites",
    archetype: "point",
    source: { kind: "static", file: "/map/nuclear.geojson", attribution: "IAEA / GEV" },
    color: GREEN,
    zoom: [2, 20],
    pointCap: 1_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "intel",
    label: "Intel hotspots",
    archetype: "point",
    source: { kind: "static", file: "/map/intel.geojson", attribution: "GEV" },
    color: VIOLET,
    zoom: [0, 20],
    pointCap: 500,
    linkRadiusM: 100_000,
    defaultOn: false,
    status: "live",
  },
  // Public webcams / city CCTV (spec 0006 AC-11): viewport gated, client direct,
  // NEVER a resolution input — so no linkRadiusM (you cannot bet on a camera).
  {
    id: "cameras",
    label: "Live cameras",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/cameras",
      attribution: "Public webcams (per-source terms)",
    },
    color: CYAN,
    zoom: [5, 20], // heavy: only load when zoomed into a region
    pointCap: 400,
    defaultOn: false,
    status: "live",
  },
  {
    id: "volcanoes",
    label: "Volcanoes",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/volcanoes", attribution: "NASA EONET" },
    color: ORANGE,
    zoom: [0, 20],
    pointCap: 500,
    linkRadiusM: 100_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "storms",
    label: "Severe storms",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/storms", attribution: "NASA EONET" },
    color: CYAN,
    zoom: [0, 20],
    pointCap: 300,
    linkRadiusM: 200_000,
    defaultOn: false,
    status: "live",
  },
  // Spec 0019 AC-4: tropical cyclones, disaster alerts and the auroral oval.
  {
    id: "cyclones",
    label: "Tropical cyclones",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/cyclones", attribution: "NOAA NHC" },
    color: VIOLET,
    zoom: [0, 20],
    pointCap: 100,
    linkRadiusM: 300_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "disasters",
    label: "Disaster alerts",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/disasters",
      attribution: "GDACS (EC JRC, UN OCHA)",
    },
    color: [74, 222, 128, 220],
    zoom: [0, 20],
    pointCap: 400,
    linkRadiusM: 200_000,
    defaultOn: false,
    status: "live",
  },
  {
    id: "aurora",
    label: "Space weather",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/aurora",
      attribution: "NOAA SWPC (OVATION, Kp)",
    },
    color: [45, 212, 191, 200],
    zoom: [0, 20],
    pointCap: 4000,
    defaultOn: false,
    status: "live",
  },
  // Spec 0019 AC-18: resolvable feeds, each with a template and a readout.
  {
    id: "power_prices",
    label: "Power prices",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/power_prices",
      attribution: "Energy-Charts (Bundesnetzagentur | SMARD.de, CC BY 4.0)",
    },
    color: [250, 204, 21, 220],
    zoom: [0, 20],
    pointCap: 50,
    defaultOn: false,
    status: "live",
  },
  {
    id: "launches",
    label: "Rocket launches",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/launches",
      attribution: "Launch Library 2 (The Space Devs)",
    },
    color: [226, 232, 240, 220],
    zoom: [0, 20],
    pointCap: 60,
    defaultOn: false,
    status: "live",
  },
  {
    id: "outbreaks",
    label: "Disease outbreaks",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/outbreaks",
      attribution: "WHO Disease Outbreak News",
    },
    color: [244, 114, 182, 220],
    zoom: [0, 20],
    pointCap: 100,
    defaultOn: false,
    status: "live",
  },
  {
    id: "sanctions",
    label: "Sanctions",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/sanctions", attribution: "OFAC Recent Actions" },
    color: [148, 163, 184, 230],
    zoom: [0, 20],
    pointCap: 100,
    defaultOn: false,
    status: "live",
  },
  {
    id: "ground_stops",
    label: "Airport ground stops",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/ground_stops", attribution: "FAA NAS status" },
    color: [248, 113, 113, 230],
    zoom: [0, 20],
    pointCap: 80,
    defaultOn: false,
    status: "live",
  },
  {
    id: "gps_jam",
    label: "GPS interference",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/gps_jam",
      attribution: "ADS-B position accuracy (adsb.lol), our readings",
    },
    color: [251, 113, 133, 220],
    zoom: [0, 20],
    pointCap: 400,
    defaultOn: false,
    status: "live",
  },
  // Spec 0019 AC-22: evidence only, never a resolution source.
  {
    id: "osint",
    label: "OSINT channels",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/osint",
      attribution:
        "Telegram public channel previews (partisan, evidence only); Places: GeoNames (CC BY 4.0)",
    },
    color: [56, 189, 248, 200],
    zoom: [0, 20],
    pointCap: 300,
    defaultOn: false,
    status: "live",
  },
  {
    id: "airquality",
    label: "Air quality",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/airquality", attribution: "Open-Meteo" },
    color: MAGENTA,
    zoom: [0, 20],
    pointCap: 100,
    defaultOn: false,
    status: "live",
  },
  {
    id: "satellites",
    label: "Satellites (live)",
    archetype: "point",
    source: { kind: "dynamic", endpoint: "/api/map/satellites", attribution: "CelesTrak (SGP4)" },
    color: SLATE,
    zoom: [0, 20],
    pointCap: 800,
    defaultOn: false,
    status: "live",
  },
  // Stocks and crypto (spec 0016 market sources) live in their own section (the
  // prices panel), not as pins on the globe; the layer stays for the card and the
  // create flow but is hidden from the rail.
  {
    id: "quotes",
    label: "Stocks and crypto",
    archetype: "point",
    source: {
      kind: "dynamic",
      endpoint: "/api/map/quotes",
      attribution: "Finnhub · Yahoo Finance · Google Finance · CoinGecko · Binance",
    },
    color: GREEN,
    zoom: [0, 20],
    pointCap: 200,
    defaultOn: false,
    status: "live",
    hidden: true,
  },
];

export const layerById = (id: LayerId): LayerConfig | undefined => LAYERS.find((l) => l.id === id);

export const defaultActiveLayers = (): LayerId[] =>
  LAYERS.filter((l) => l.defaultOn && !l.hidden).map((l) => l.id);

/** The layers the rail offers (hidden ones have their own section). */
export const railLayers = (): LayerConfig[] => LAYERS.filter((l) => !l.hidden);

export const liveLayers = (): LayerConfig[] => LAYERS.filter((l) => l.status === "live");
