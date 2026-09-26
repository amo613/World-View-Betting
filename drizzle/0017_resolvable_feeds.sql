-- Spec 0019 AC-18 and AC-21: the market kinds of the new resolvable feeds, and the
-- engine's hourly log of FAA ground stops and ground delay programs (the FAA lists
-- only what is active now; a ground stop market reads this log).
ALTER TYPE market_kind ADD VALUE IF NOT EXISTS 'energy_price';
--> statement-breakpoint
ALTER TYPE market_kind ADD VALUE IF NOT EXISTS 'launch';
--> statement-breakpoint
ALTER TYPE market_kind ADD VALUE IF NOT EXISTS 'outbreak';
--> statement-breakpoint
ALTER TYPE market_kind ADD VALUE IF NOT EXISTS 'sanctions';
--> statement-breakpoint
ALTER TYPE market_kind ADD VALUE IF NOT EXISTS 'ground_stop';
--> statement-breakpoint
ALTER TYPE market_kind ADD VALUE IF NOT EXISTS 'gps_jam';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ground_stop_log (
  airport text NOT NULL,
  hour timestamptz NOT NULL,
  kind text NOT NULL,
  reason text,
  PRIMARY KEY (airport, hour, kind)
);
