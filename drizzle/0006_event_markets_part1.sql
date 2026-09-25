-- Spec 0017 migration part 1 (event markets and optimistic resolution): the market
-- kind and resolution mode, the rules every market shows, the evidence store, the
-- mirrored proposals and disputes, and the agent's run log. The later tables
-- (scheduled_events, transcripts, topic_seeds) land with the slices that use them.
DO $$ BEGIN
  CREATE TYPE market_kind AS ENUM (
    'price', 'quake', 'fire', 'flights', 'truth_posts', 'mention_count', 'executive_orders',
    'vote_result', 'poll_threshold', 'sports_result', 'econ_release', 'hazard', 'attention', 'free_form'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE resolution_mode AS ENUM ('direct', 'optimistic');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE deadline_kind AS ENUM ('by_date', 'scheduled_event');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE cancel_rule AS ENUM ('resolve_no', 'void');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE evidence_origin AS ENUM ('agent', 'feed', 'user_hint', 'admin');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE evidence_source_kind AS ENUM ('web_page', 'feed_snapshot', 'transcript', 'search_result', 'api_response');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE evidence_review_status AS ENUM ('pending', 'checked', 'rejected', 'used');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE proposal_status AS ENUM ('in_challenge', 'disputed', 'finalized', 'overturned', 'rejected', 'voided');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE dispute_decision AS ENUM ('upheld', 'overturned', 'rejected', 'voided', 'timed_out');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE agent_run_kind AS ENUM ('propose', 'check_hint', 'early_check', 'recheck', 'write_rules', 'approve');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE agent_verdict AS ENUM (
    'propose', 'no_evidence', 'not_yet', 'sources_disagree', 'escalate', 'approved', 'rejected', 'error'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE resolution_path AS ENUM ('direct', 'optimistic', 'admin');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TYPE refund_reason ADD VALUE IF NOT EXISTS 'event_cancelled';
--> statement-breakpoint
ALTER TYPE refund_reason ADD VALUE IF NOT EXISTS 'dispute_timeout';
--> statement-breakpoint
ALTER TABLE markets
  ADD COLUMN IF NOT EXISTS kind market_kind,
  ADD COLUMN IF NOT EXISTS resolution_mode resolution_mode NOT NULL DEFAULT 'direct',
  ADD COLUMN IF NOT EXISTS rules_text text,
  ADD COLUMN IF NOT EXISTS deadline_kind deadline_kind,
  ADD COLUMN IF NOT EXISTS cancel_rule cancel_rule;
--> statement-breakpoint
ALTER TABLE market_drafts
  ADD COLUMN IF NOT EXISTS kind market_kind,
  ADD COLUMN IF NOT EXISTS resolution_mode resolution_mode,
  ADD COLUMN IF NOT EXISTS rules_text text,
  ADD COLUMN IF NOT EXISTS deadline_kind deadline_kind,
  ADD COLUMN IF NOT EXISTS cancel_rule cancel_rule,
  ADD COLUMN IF NOT EXISTS user_question text,
  ADD COLUMN IF NOT EXISTS approval_reason text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS agent_runs (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  market_id bigint REFERENCES markets(id),
  -- A rules or approval run happens on a draft, before any market exists.
  draft_id bigint REFERENCES market_drafts(id),
  kind agent_run_kind NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  model text,
  prompt text,
  response text,
  evidence_ids jsonb,
  counts jsonb,
  verdict agent_verdict,
  reason text,
  outcome_index smallint,
  observed_value numeric,
  cost_usd numeric(12, 6),
  error text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_runs_market_started_idx ON agent_runs (market_id, started_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_runs_started_idx ON agent_runs (started_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS market_proposals (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  market_id bigint NOT NULL REFERENCES markets(id),
  round integer NOT NULL,
  proposal_pubkey text,
  proposer_pubkey text,
  outcome_index smallint NOT NULL,
  observed_value numeric,
  evidence_bundle_sha256 text,
  bond_amount numeric(20, 0),
  proposed_at timestamptz,
  challenge_ends_at timestamptz,
  is_early boolean NOT NULL DEFAULT false,
  status proposal_status NOT NULL DEFAULT 'in_challenge',
  finalized_at timestamptz,
  agent_run_id bigint REFERENCES agent_runs(id),
  tx_sig text,
  slot bigint,
  CONSTRAINT market_proposals_market_round_uk UNIQUE (market_id, round)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS evidence (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  market_id bigint NOT NULL REFERENCES markets(id),
  proposal_id bigint REFERENCES market_proposals(id),
  origin evidence_origin NOT NULL,
  submitted_by_wallet text,
  url text,
  registrable_domain text,
  source_kind evidence_source_kind NOT NULL,
  transcript_id bigint,
  fetched_at timestamptz,
  http_status smallint,
  content_sha256 text,
  content_gz bytea,
  title text,
  event_date_detected date,
  excerpt text,
  review_status evidence_review_status NOT NULL DEFAULT 'pending',
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS evidence_market_created_idx ON evidence (market_id, created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS market_disputes (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  proposal_id bigint NOT NULL UNIQUE REFERENCES market_proposals(id),
  disputer_pubkey text NOT NULL,
  bond_amount numeric(20, 0),
  reason text,
  reason_sha256 text,
  evidence_id bigint REFERENCES evidence(id),
  disputed_at timestamptz,
  decision dispute_decision,
  decided_outcome_index smallint,
  decided_by text REFERENCES users(id),
  decided_at timestamptz,
  decision_note text,
  payout_disputer numeric(20, 0),
  payout_proposer numeric(20, 0),
  protocol_cut numeric(20, 0),
  alarm_level smallint NOT NULL DEFAULT 0,
  tx_sig text,
  slot bigint
);
--> statement-breakpoint
ALTER TABLE resolutions
  ADD COLUMN IF NOT EXISTS proposal_id bigint REFERENCES market_proposals(id),
  ADD COLUMN IF NOT EXISTS path resolution_path;
