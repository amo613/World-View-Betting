-- Spec 0017 step 3 (the truth_posts tracer). A post count's evidence is the post
-- itself, named by its post id and timestamp (index "Value sourcing": "evidence rows
-- from the mirror poller (post id, timestamp)"). A post is stored once per market,
-- however often a poll sees it, so a post deleted later still counts (AC-8).
ALTER TABLE evidence
  ADD COLUMN IF NOT EXISTS external_ref text,
  ADD COLUMN IF NOT EXISTS event_at timestamptz;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS evidence_market_external_ref_uk ON evidence (market_id, external_ref) WHERE external_ref IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS evidence_market_event_at_idx ON evidence (market_id, event_at);
