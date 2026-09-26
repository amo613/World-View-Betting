-- Spec 0019 AC-19: weather and conflict count markets, and the day log of conflict
-- events per country and source (GDELT material conflict, UCDP), folded hourly from
-- the conflict layer so the counts outlive the layer's retention.
ALTER TYPE market_kind ADD VALUE IF NOT EXISTS 'weather';
--> statement-breakpoint
ALTER TYPE market_kind ADD VALUE IF NOT EXISTS 'conflict_count';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS conflict_day_log (
  country text NOT NULL,
  day date NOT NULL,
  source text NOT NULL,
  events integer NOT NULL,
  PRIMARY KEY (country, day, source)
);
