-- The map keeps no position history in Postgres: a day of ship reports filled the
-- 5 GB volume on 2026-09-25. Tracks live in Redis (engine layers/track.rs); every
-- reader uses map_events_latest.
DROP TABLE IF EXISTS "map_events";
