-- Spec 0019 AC-2: what happens in the five edge cases (death, postponement, source
-- outage, revision, ambiguity), each an action and a note; drafts carry the agent's
-- answer, markets the published cases (the engine backfills the kind's defaults).
ALTER TABLE "market_drafts" ADD COLUMN IF NOT EXISTS "edge_cases" jsonb;
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "edge_cases" jsonb;
