-- Spec 0017 steps 4 and 9 ("the later tables land with the slices that use them"):
-- scheduled events drive trading close and cancellation (AC-3), transcripts are
-- stored once per source and reference and shared by every market on the same event
-- (AC-11), and topic seeds feed the factory's event drafts (AC-5).
DO $$ BEGIN
  CREATE TYPE scheduled_event_kind AS ENUM ('speech', 'press_conference', 'match', 'race', 'data_release', 'legislative_session', 'poll_publication', 'other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE scheduled_event_status AS ENUM ('scheduled', 'live', 'finished', 'cancelled', 'postponed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE transcript_source AS ENUM ('factbase', 'youtube', 'other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE topic_seed_source AS ENUM ('news', 'polymarket', 'kalshi', 'calendar');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS scheduled_events (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  kind scheduled_event_kind NOT NULL,
  title text NOT NULL,
  subject text,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  latitude double precision,
  longitude double precision,
  country text,
  source text NOT NULL,
  external_ref text NOT NULL,
  status scheduled_event_status NOT NULL DEFAULT 'scheduled',
  status_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduled_events_source_ref_uk UNIQUE (source, external_ref)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS scheduled_events_starts_idx ON scheduled_events (starts_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS transcripts (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  scheduled_event_id bigint REFERENCES scheduled_events(id),
  source transcript_source NOT NULL,
  source_ref text NOT NULL,
  title text,
  event_date date,
  segments jsonb NOT NULL,
  speech_only boolean NOT NULL DEFAULT false,
  word_count integer NOT NULL DEFAULT 0,
  content_sha256 text NOT NULL,
  -- When the current hash was first seen: a transcript counts once two fetches at
  -- least an hour apart gave the same hash (AC-7 stability).
  first_seen_sha256_at timestamptz NOT NULL DEFAULT now(),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transcripts_source_ref_uk UNIQUE (source, source_ref)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS topic_seeds (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  source topic_seed_source NOT NULL,
  title text NOT NULL,
  url text,
  external_ref text NOT NULL,
  score double precision NOT NULL DEFAULT 0,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  draft_id bigint REFERENCES market_drafts(id),
  CONSTRAINT topic_seeds_source_ref_uk UNIQUE (source, external_ref)
);
--> statement-breakpoint
ALTER TABLE markets ADD COLUMN IF NOT EXISTS scheduled_event_id bigint REFERENCES scheduled_events(id);
--> statement-breakpoint
ALTER TABLE market_drafts
  ADD COLUMN IF NOT EXISTS scheduled_event_id bigint REFERENCES scheduled_events(id),
  ADD COLUMN IF NOT EXISTS topic_seed_id bigint REFERENCES topic_seeds(id);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE evidence ADD CONSTRAINT evidence_transcript_fk FOREIGN KEY (transcript_id) REFERENCES transcripts(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
