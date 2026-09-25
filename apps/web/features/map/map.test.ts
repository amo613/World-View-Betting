import { describe, expect, it } from "vitest";
import {
  capPoints,
  cellSizeDegForZoom,
  hexbinAggregate,
  isVisibleAtZoom,
  pointsInBbox,
  shouldAggregate,
  type MapLayerPoint,
} from "./aggregation";
import { classifyClick, resolveFusion } from "./fusion";
import { normalizePhoton } from "./geocode";
import { haversineMeters, linkedMarkets, withinRadius } from "./linking";
import { layerHexbinQuery, layerSamplesQuery, linkedMarketsQuery, inBbox } from "./query";
import { LAYERS, defaultActiveLayers, layerById, liveLayers } from "./registry";
import { SAMPLE_MARKETS } from "./sampleMarkets";
import {
  globeZoomForHeight,
  approxBboxForView,
  flyToDurationMs,
  prefersReducedMotion,
  zoomForBinExpand,
} from "./viewport";

describe("layer registry", () => {
  it("defines the full v1 taxonomy with unique ids and valid archetypes", () => {
    const ids = LAYERS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length); // unique
    expect(ids).toContain("conflict");
    expect(ids).toContain("instability");
    const archetypes = new Set(LAYERS.map((l) => l.archetype));
    expect(archetypes).toEqual(new Set(["point", "path", "arc", "choropleth", "dense"]));
  });

  it("every entry pins an archetype, a source, and a point cap", () => {
    for (const l of LAYERS) {
      expect(l.pointCap).toBeGreaterThan(0);
      expect(l.source.kind === "static" ? l.source.file : l.source.endpoint).toBeTruthy();
      if (l.source.kind === "dynamic") expect(l.liveWindowSecs ?? 1).toBeGreaterThan(0);
    }
  });

  it("the dynamic layers are live now, fed by real free public data", () => {
    // conflict (GDELT Events), quakes (USGS), fires (FIRMS), flights (adsb.lol),
    // ships (AISStream), news (RSS), instability (GDELT+CII) all resolve to real
    // feeds — none are stubbed any more.
    for (const id of [
      "conflict",
      "quakes",
      "fires",
      "flights",
      "ships",
      "news",
      "instability",
    ] as const) {
      expect(layerById(id)?.status).toBe("live");
    }
    expect(liveLayers().some((l) => l.id === "conflict")).toBe(true);
    expect(defaultActiveLayers()).toContain("conflict");
  });
});

describe("aggregation rules", () => {
  const conflict = layerById("conflict")!;
  const chokepoints = layerById("chokepoints")!;

  it("aggregates a dense layer below its zoom or over its count", () => {
    expect(shouldAggregate(conflict, 2, 10)).toBe(true); // below switchZoomBelow 4
    expect(shouldAggregate(conflict, 10, 10)).toBe(false); // zoomed in, few points
    expect(shouldAggregate(conflict, 10, 5_000)).toBe(true); // over count
  });

  it("never aggregates a non dense archetype", () => {
    expect(shouldAggregate(chokepoints, 0, 100_000)).toBe(false);
  });

  it("caps points to the layer budget and respects the zoom range", () => {
    expect(capPoints(chokepoints, new Array(200).fill(0))).toHaveLength(chokepoints.pointCap);
    expect(isVisibleAtZoom(layerById("ports")!, 1)).toBe(false); // ports start at zoom 3
    expect(isVisibleAtZoom(layerById("ports")!, 5)).toBe(true);
  });
});

describe("map to market linking", () => {
  it("haversine measures real distance", () => {
    const d = haversineMeters({ longitude: 0, latitude: 0 }, { longitude: 1, latitude: 0 });
    expect(Math.round(d / 1000)).toBe(111); // ~111 km per degree at the equator
    expect(
      withinRadius({ longitude: 0, latitude: 0 }, { longitude: 0.1, latitude: 0 }, 50_000),
    ).toBe(true);
  });

  it("links markets within the radius or by matching binding", () => {
    const event = { longitude: 30, latitude: 30, bindingKey: "gdelt:conflict:EG" };
    const markets = [
      { marketId: "near", longitude: 30.1, latitude: 30.0 },
      { marketId: "far", longitude: 120, latitude: -10 },
      { marketId: "bound", longitude: 120, latitude: -10, bindingKey: "gdelt:conflict:EG" },
    ];
    const linked = linkedMarkets(event, markets, 50_000).map((m) => m.marketId);
    expect(linked).toContain("near");
    expect(linked).toContain("bound");
    expect(linked).not.toContain("far");
  });
});

describe("dynamic pipeline SQL", () => {
  const conflict = layerById("conflict")!;
  const bbox = { minLon: 20, minLat: 10, maxLon: 40, maxLat: 30 };

  it("prunes by time window first, then the bbox envelope, capped", () => {
    const q = layerSamplesQuery(conflict, bbox, 1_800_000_000);
    expect(q.sql).toContain("observed_at >= to_timestamp");
    expect(q.sql).toContain("ST_MakeEnvelope");
    expect(q.params[0]).toBe("conflict");
    expect(q.params[1]).toBe(1_800_000_000 - (conflict.liveWindowSecs ?? 0)); // since
    expect(q.params[q.params.length - 1]).toBe(conflict.pointCap);
  });

  it("aggregates into a hexbin grid", () => {
    const q = layerHexbinQuery(conflict, bbox, 1_800_000_000, 5);
    expect(q.sql).toContain("width_bucket");
    expect(q.sql).toContain("count(*)");
  });

  it("links markets by ST_DWithin plus binding match", () => {
    const q = linkedMarketsQuery(30, 20, 50_000, "gdelt:conflict:EG");
    expect(q.sql).toContain("ST_DWithin");
    expect(q.sql).toContain("oracle_bindings");
    expect(q.params).toEqual([30, 20, 50_000, "gdelt:conflict:EG"]);
  });
});

describe("geocode normalizer", () => {
  it("maps Photon GeoJSON to name + coordinates", () => {
    const raw = {
      features: [
        {
          geometry: { coordinates: [13.4, 52.52] },
          properties: { name: "Berlin", country: "Germany" },
        },
        { geometry: {}, properties: {} }, // dropped: no coordinates
      ],
    };
    const results = normalizePhoton(raw);
    expect(results).toHaveLength(1);
    expect(results[0]).toEqual({ name: "Berlin, Germany", longitude: 13.4, latitude: 52.52 });
  });
});

describe("server aggregation: bbox filter, hexbin, cell size", () => {
  const bbox = { minLon: 0, minLat: 0, maxLon: 10, maxLat: 10 };

  it("keeps only points inside the bbox", () => {
    const points = [
      { x: 5, y: 5 },
      { x: 15, y: 5 },
      { x: -1, y: 5 },
    ];
    expect(
      pointsInBbox(
        points,
        bbox,
        (p) => p.x,
        (p) => p.y,
      ),
    ).toEqual([{ x: 5, y: 5 }]);
  });

  it("groups points into a lon/lat grid and centroids each bin", () => {
    const points: MapLayerPoint[] = [
      { longitude: 1, latitude: 1, name: "a", observedAt: 0 },
      { longitude: 1.2, latitude: 1.2, name: "b", observedAt: 0 },
      { longitude: 8, latitude: 8, name: "c", observedAt: 0 },
    ];
    const bins = hexbinAggregate(points, bbox, 5);
    expect(bins).toHaveLength(2);
    expect(bins.reduce((sum, b) => sum + b.count, 0)).toBe(3);
  });

  it("shrinks the cell size as zoom increases, clamped to a sane range", () => {
    expect(cellSizeDegForZoom(0)).toBeGreaterThan(cellSizeDegForZoom(6));
    expect(cellSizeDegForZoom(20)).toBeGreaterThanOrEqual(0.25);
  });
});

describe("viewport helpers", () => {
  it("shrinks the approximate bbox as zoom increases and stays within valid bounds", () => {
    const wide = approxBboxForView(0, 0, 1);
    const narrow = approxBboxForView(0, 0, 8);
    expect(narrow.maxLon - narrow.minLon).toBeLessThan(wide.maxLon - wide.minLon);
    expect(wide.minLon).toBeGreaterThanOrEqual(-180);
    expect(wide.maxLon).toBeLessThanOrEqual(180);
  });

  it("returns zero duration under reduced motion, else the base duration", () => {
    expect(flyToDurationMs(true)).toBe(0);
    expect(flyToDurationMs(false, 1_200)).toBe(1_200);
  });

  it("reduced motion reads false outside a browser", () => {
    expect(prefersReducedMotion()).toBe(false);
  });

  it("targets a zoom past the aggregation switch to expand a bin", () => {
    const conflict = layerById("conflict")!; // switchZoomBelow: 4
    const target = zoomForBinExpand(2, conflict);
    expect(target).toBeGreaterThan(4);
    expect(target).toBeLessThanOrEqual(conflict.zoom[1]);
  });
});

describe("fusion: click classification and market linking", () => {
  it("classifies a point pick", () => {
    const clicked = classifyClick(
      "chokepoints",
      { position: [56.3, 26.6], name: "Strait of Hormuz" },
      undefined,
    );
    expect(clicked).toEqual({
      layerId: "chokepoints",
      name: "Strait of Hormuz",
      longitude: 56.3,
      latitude: 26.6,
      isBin: false,
    });
  });

  it("classifies an aggregated bin", () => {
    const clicked = classifyClick("conflict", { position: [30, 30], count: 42 }, undefined);
    expect(clicked).toEqual({
      layerId: "conflict",
      name: "42 events",
      longitude: 30,
      latitude: 30,
      isBin: true,
      binCount: 42,
    });
  });

  it("classifies a path pick at its start", () => {
    const clicked = classifyClick(
      "cables",
      {
        path: [
          [1, 2],
          [3, 4],
        ],
        name: "Transatlantic",
      },
      undefined,
    );
    expect(clicked?.longitude).toBe(1);
    expect(clicked?.latitude).toBe(2);
  });

  it("classifies an arc pick at its source", () => {
    const clicked = classifyClick(
      "trade_routes",
      { source: [10, 20], target: [30, 40], name: "Route" },
      undefined,
    );
    expect(clicked?.longitude).toBe(10);
    expect(clicked?.latitude).toBe(20);
  });

  it("classifies a choropleth feature by the click coordinate", () => {
    const clicked = classifyClick(
      "instability",
      { properties: { name: "Sample region A" } },
      [31, 10],
    );
    expect(clicked).toEqual({
      layerId: "instability",
      name: "Sample region A",
      longitude: 31,
      latitude: 10,
      isBin: false,
      meta: {},
    });
  });

  it("passes the country iso, instability score and event count into meta", () => {
    const clicked = classifyClick(
      "instability",
      { properties: { name: "Ukraine", _country: "UA", _score: 72, _events: 15 } },
      [31, 49],
    );
    expect(clicked?.name).toBe("Ukraine");
    expect(clicked?.meta).toEqual({ country: "UA", instabilityScore: 72, conflictEvents: 15 });
  });

  it("returns null for an unknown layer", () => {
    expect(classifyClick("not-a-layer", { position: [1, 1], name: "x" }, undefined)).toBeNull();
  });

  it("never resolves fusion for a bin — it expands first", () => {
    const bin = classifyClick("conflict", { position: [30, 30], count: 5 }, undefined)!;
    expect(resolveFusion(bin, SAMPLE_MARKETS)).toBeNull();
  });

  it("resolves linked markets within the layer's link radius", () => {
    const clicked = classifyClick(
      "chokepoints",
      { position: [56.3, 26.6], name: "Strait of Hormuz" },
      undefined,
    )!;
    const fusion = resolveFusion(clicked, SAMPLE_MARKETS);
    expect(fusion?.linkedMarkets.map((m) => m.marketId)).toContain("market-hormuz-transit");
  });
});

describe("full bleed globe camera (spec 0016 AC-18)", () => {
  it("picks the zoom at which the globe spans ~90% of the viewport height", () => {
    // diameter = 512 * 2^z / pi  ->  900 px viewport, 810 px globe: 2^z = 810*pi/512 = 4.97 -> z ~ 2.31
    expect(globeZoomForHeight(900)).toBeCloseTo(2.31, 1);
    expect(globeZoomForHeight(1200)).toBeGreaterThan(globeZoomForHeight(900));
    expect(globeZoomForHeight(300)).toBeGreaterThanOrEqual(1.2);
    expect(globeZoomForHeight(5000)).toBeLessThanOrEqual(3.2);
  });
});

describe("inBbox (the Redis snapshot's viewport filter)", () => {
  it("contains points inside, excludes outside, and wraps across the antimeridian", () => {
    const box = { minLon: -10, minLat: 40, maxLon: 30, maxLat: 60 };
    expect(inBbox(2, 48, box)).toBe(true);
    expect(inBbox(40, 48, box)).toBe(false);
    expect(inBbox(2, 70, box)).toBe(false);
    const wrap = { minLon: 170, minLat: -10, maxLon: -170, maxLat: 10 };
    expect(inBbox(175, 0, wrap)).toBe(true);
    expect(inBbox(-175, 0, wrap)).toBe(true);
    expect(inBbox(0, 0, wrap)).toBe(false);
  });
});
