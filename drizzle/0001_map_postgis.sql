-- 0005 Live map layers: PostGIS spatial indexes (spec 0002 migration dependency,
-- flagged in the 0005 follow-up). Requires the PostGIS extension, which the local
-- TimescaleDB image lacks; swap dev to timescale/timescaledb-ha:pg16 (bundles
-- PostGIS) or `CREATE EXTENSION postgis` on a build that has it, then apply this.
-- Drizzle Kit does not model generated geometry columns, so this is hand written
-- and applied after the base migration.

CREATE EXTENSION IF NOT EXISTS postgis;

-- markets: a point geometry from lat/lon + a GiST index for ST_DWithin market
-- linking (AC-5). NULL coordinates yield NULL geom, which GiST skips.
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "geom" geometry(Point, 4326)
  GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint("longitude"::double precision, "latitude"::double precision), 4326)) STORED;
CREATE INDEX IF NOT EXISTS "markets_geom_gix" ON "markets" USING GIST ("geom");

-- feed_samples: a point geometry + GiST for bounding box viewport queries (AC-6).
-- The hypertable prunes by time first, then this index filters the bbox.
ALTER TABLE "feed_samples" ADD COLUMN IF NOT EXISTS "geom" geometry(Point, 4326)
  GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint("longitude"::double precision, "latitude"::double precision), 4326)) STORED;
CREATE INDEX IF NOT EXISTS "feed_samples_geom_gix" ON "feed_samples" USING GIST ("geom");
