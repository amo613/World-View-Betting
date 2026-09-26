-- Spec 0019 AC-21: GPS interference per 1 degree cell and hour, folded from our
-- flight readings (aircraft seen, and those with NACp 7 or below).
CREATE TABLE IF NOT EXISTS gps_jam_log (
  cell_lat integer NOT NULL,
  cell_lon integer NOT NULL,
  hour timestamptz NOT NULL,
  aircraft integer NOT NULL,
  degraded integer NOT NULL,
  PRIMARY KEY (cell_lat, cell_lon, hour)
);
