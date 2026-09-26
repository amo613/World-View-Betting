-- Spec 0019 AC-20: cii-v4. US travel advisory levels (the floors), the hourly log of
-- military aircraft per country (the security part), the band, the advisory and the
-- score of a day ago on each country, and the daily alerts of a large 24 hour change.
CREATE TABLE IF NOT EXISTS travel_advisories (
  country text PRIMARY KEY,
  level smallint NOT NULL,
  title text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS military_flight_log (
  country text NOT NULL,
  hour timestamptz NOT NULL,
  aircraft integer NOT NULL,
  PRIMARY KEY (country, hour)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS instability_alerts (
  country text NOT NULL,
  day date NOT NULL,
  score numeric NOT NULL,
  delta numeric NOT NULL,
  band text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (country, day)
);
--> statement-breakpoint
ALTER TABLE country_instability ADD COLUMN IF NOT EXISTS band text;
--> statement-breakpoint
ALTER TABLE country_instability ADD COLUMN IF NOT EXISTS advisory_level smallint;
--> statement-breakpoint
ALTER TABLE country_instability ADD COLUMN IF NOT EXISTS score_24h numeric;
--> statement-breakpoint
ALTER TABLE country_instability ADD COLUMN IF NOT EXISTS score_24h_at timestamptz;
