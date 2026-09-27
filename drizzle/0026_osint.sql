-- Spec 0021 (OSINT channel intelligence): managed Telegram channels, the posts the
-- analyst keeps and the events they form, discovery candidates, plus the enum values
-- the analyst runs, the seeds and the admin audit need.
DO $$ BEGIN CREATE TYPE osint_category AS ENUM ('finance', 'crypto', 'politics', 'disaster', 'tech', 'news', 'conflict'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE osint_camp AS ENUM ('russia', 'russia_opposition', 'ukraine', 'israel', 'palestine', 'iran_axis', 'iran_opposition', 'gulf', 'turkey', 'sudan_rsf', 'us_government', 'western_media', 'neutral', 'other'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE osint_stance AS ENUM ('asserts', 'attributes', 'refutes'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE osint_channel_status AS ENUM ('active', 'paused', 'removed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE osint_event_status AS ENUM ('claim', 'confirmed', 'contradicted'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE osint_candidate_status AS ENUM ('pending', 'approved', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TYPE agent_run_kind ADD VALUE IF NOT EXISTS 'osint_analyze';
--> statement-breakpoint
ALTER TYPE agent_run_kind ADD VALUE IF NOT EXISTS 'osint_confirm';
--> statement-breakpoint
ALTER TYPE agent_run_kind ADD VALUE IF NOT EXISTS 'osint_assess';
--> statement-breakpoint
ALTER TYPE agent_verdict ADD VALUE IF NOT EXISTS 'ok';
--> statement-breakpoint
ALTER TYPE topic_seed_source ADD VALUE IF NOT EXISTS 'osint';
--> statement-breakpoint
ALTER TYPE moderation_target ADD VALUE IF NOT EXISTS 'osint_channel';
--> statement-breakpoint
ALTER TYPE moderation_target ADD VALUE IF NOT EXISTS 'osint_candidate';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'osint_channel_add';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'osint_channel_update';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'osint_channel_pause';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'osint_channel_resume';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'osint_channel_remove';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'osint_candidate_approve';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'osint_candidate_reject';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS osint_channels (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  handle text NOT NULL,
  title text,
  category osint_category NOT NULL,
  camp osint_camp NOT NULL,
  bloc text NOT NULL,
  language text NOT NULL,
  home_iso char(2),
  verified boolean NOT NULL DEFAULT false,
  status osint_channel_status NOT NULL DEFAULT 'active',
  status_reason text,
  trust_prior real NOT NULL CHECK (trust_prior >= 0 AND trust_prior <= 1),
  confirmed_count integer NOT NULL DEFAULT 0,
  contradicted_count integer NOT NULL DEFAULT 0,
  trust real NOT NULL,
  filter jsonb,
  posts_per_day real NOT NULL DEFAULT 0,
  last_fetch_at timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0,
  added_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS osint_channels_handle_uk ON osint_channels (lower(handle));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS osint_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category osint_category NOT NULL,
  event_type text NOT NULL,
  title_en text NOT NULL,
  title_de text NOT NULL,
  summary_en text NOT NULL,
  summary_de text NOT NULL,
  place text,
  country char(2),
  latitude double precision,
  longitude double precision,
  precision text NOT NULL CHECK (precision IN ('place', 'country', 'none')),
  status osint_event_status NOT NULL DEFAULT 'claim',
  disputed boolean NOT NULL DEFAULT false,
  score real NOT NULL DEFAULT 0,
  importance real NOT NULL DEFAULT 0,
  camps osint_camp[] NOT NULL DEFAULT '{}',
  channel_count integer NOT NULL DEFAULT 0,
  first_post_at timestamptz NOT NULL,
  last_post_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  confirmed_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS osint_events_activity ON osint_events (last_post_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS osint_events_status ON osint_events (status, importance DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS osint_events_country ON osint_events (country);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS osint_events_confirmed ON osint_events (confirmed_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS osint_posts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  channel_id bigint NOT NULL REFERENCES osint_channels(id),
  tg_post_id bigint NOT NULL,
  event_id bigint REFERENCES osint_events(id),
  posted_at timestamptz NOT NULL,
  text text NOT NULL,
  lang text,
  text_en text,
  text_de text,
  views integer,
  forwarded_from text,
  stance osint_stance NOT NULL,
  relevance real NOT NULL,
  importance real NOT NULL,
  place text,
  country char(2),
  latitude double precision,
  longitude double precision,
  agent_run_id bigint REFERENCES agent_runs(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS osint_posts_channel_post_uk ON osint_posts (channel_id, tg_post_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS osint_posts_event ON osint_posts (event_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS osint_posts_posted ON osint_posts (posted_at DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS osint_candidates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  handle text NOT NULL,
  forward_count integer NOT NULL DEFAULT 0,
  forwarded_by jsonb NOT NULL DEFAULT '{}',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  assessment jsonb,
  assessed_at timestamptz,
  status osint_candidate_status NOT NULL DEFAULT 'pending',
  decided_by text,
  decided_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS osint_candidates_handle_uk ON osint_candidates (lower(handle));
--> statement-breakpoint
INSERT INTO osint_channels (handle, category, camp, bloc, language, home_iso, trust_prior, trust, filter) VALUES
  ('intelslava', 'conflict', 'russia', 'Russia', 'en', 'RU', 0.30, 0.30, NULL),
  ('rybar', 'conflict', 'russia', 'Russia', 'ru', 'RU', 0.35, 0.35, NULL),
  ('militarysummary', 'conflict', 'russia', 'Russia', 'en', 'RU', 0.30, 0.30, NULL),
  ('mod_russia_en', 'conflict', 'russia', 'Russia official', 'en', 'RU', 0.45, 0.45, NULL),
  ('africaninitiative', 'conflict', 'russia', 'Russia state linked', 'ru', NULL, 0.25, 0.25, NULL),
  ('DeepStateUA', 'conflict', 'ukraine', 'Ukraine', 'uk', 'UA', 0.50, 0.50, NULL),
  ('UkraineNow', 'conflict', 'ukraine', 'Ukraine', 'uk', 'UA', 0.40, 0.40, NULL),
  ('wartranslated', 'conflict', 'ukraine', 'Ukraine', 'en', 'UA', 0.45, 0.45, NULL),
  ('GeneralStaffZSU', 'conflict', 'ukraine', 'Ukraine official', 'uk', 'UA', 0.55, 0.55, NULL),
  ('idfofficial', 'conflict', 'israel', 'Israel official', 'en', 'IL', 0.55, 0.55, NULL),
  ('abualiexpress', 'conflict', 'israel', 'Israel leaning', 'he', 'IL', 0.35, 0.35, NULL),
  ('QudsNen', 'conflict', 'palestine', 'Palestine', 'en', 'PS', 0.35, 0.35, NULL),
  ('Middle_East_Spectator', 'conflict', 'iran_axis', 'Axis leaning', 'en', NULL, 0.30, 0.30, NULL),
  ('presstv', 'conflict', 'iran_axis', 'Iran state', 'en', 'IR', 0.30, 0.30, NULL),
  ('army21ye', 'conflict', 'iran_axis', 'Houthi', 'ar', 'YE', 0.25, 0.25, NULL),
  ('iranintltv', 'conflict', 'iran_opposition', 'Iran opposition', 'fa', 'IR', 0.35, 0.35, NULL),
  ('RSFSudan', 'conflict', 'sudan_rsf', 'RSF Sudan', 'ar', 'SD', 0.25, 0.25, NULL),
  ('CIG_telegram', 'conflict', 'neutral', 'Aggregator', 'en', NULL, 0.35, 0.35, NULL),
  ('financialjuice', 'finance', 'neutral', 'Neutral wire', 'en', NULL, 0.70, 0.70, NULL),
  ('WalterBloomberg', 'finance', 'neutral', 'Neutral wire', 'en', NULL, 0.60, 0.60, NULL),
  ('bloomberg', 'finance', 'neutral', 'Mainstream', 'en', NULL, 0.85, 0.85, NULL),
  ('livemint', 'finance', 'neutral', 'Mainstream India', 'en', 'IN', 0.60, 0.60, NULL),
  ('interfaxonline', 'finance', 'russia', 'Russia wire', 'ru', 'RU', 0.55, 0.55, NULL),
  ('centralbank_russia', 'finance', 'russia', 'Russia official', 'ru', 'RU', 0.80, 0.80, NULL),
  ('WatcherGuru', 'crypto', 'neutral', 'Crypto news', 'en', NULL, 0.50, 0.50, NULL),
  ('whale_alert_io', 'crypto', 'neutral', 'Automated', 'en', NULL, 0.80, 0.80, NULL),
  ('lookonchainchannel', 'crypto', 'neutral', 'Analytics', 'en', NULL, 0.55, 0.55, NULL),
  ('binance_announcements', 'crypto', 'neutral', 'Official exchange', 'en', NULL, 0.85, 0.85, NULL),
  ('cointelegraph', 'crypto', 'neutral', 'Trade press', 'en', NULL, 0.55, 0.55, NULL),
  ('wublockchainenglish', 'crypto', 'neutral', 'Trade press Asia', 'en', NULL, 0.55, 0.55, NULL),
  ('EuropeElects', 'politics', 'neutral', 'Polls', 'en', NULL, 0.75, 0.75, NULL),
  ('real_DonaldJTrump', 'politics', 'us_government', 'US administration', 'en', 'US', 0.50, 0.50, NULL),
  ('MFARussia', 'politics', 'russia', 'Russia official', 'en', 'RU', 0.45, 0.45, NULL),
  ('V_Zelenskiy_official', 'politics', 'ukraine', 'Ukraine official', 'uk', 'UA', 0.55, 0.55, NULL),
  ('trtworld', 'politics', 'turkey', 'Turkey state', 'en', 'TR', 0.50, 0.50, NULL),
  ('meduzalive', 'politics', 'russia_opposition', 'Russia independent', 'ru', 'RU', 0.55, 0.55, NULL),
  ('NIUSde', 'politics', 'western_media', 'Germany right populist', 'de', 'DE', 0.35, 0.35, NULL),
  ('LastQuake2', 'disaster', 'neutral', 'Official seismology', 'en', NULL, 0.85, 0.85, '{"minMagnitude": 5}'),
  ('aviationherald', 'disaster', 'neutral', 'Aviation incidents', 'en', NULL, 0.70, 0.70, NULL),
  ('dsns_telegram', 'disaster', 'ukraine', 'Ukraine official', 'uk', 'UA', 0.60, 0.60, NULL),
  ('mchs_official', 'disaster', 'russia', 'Russia official', 'ru', 'RU', 0.50, 0.50, NULL),
  ('netblocks', 'tech', 'neutral', 'Outage monitor', 'en', NULL, 0.85, 0.85, NULL),
  ('thehackernews', 'tech', 'neutral', 'Trade press', 'en', NULL, 0.65, 0.65, NULL),
  ('bleepingcomputer', 'tech', 'neutral', 'Trade press', 'en', NULL, 0.70, 0.70, NULL),
  ('RansomLook', 'tech', 'neutral', 'Automated', 'en', NULL, 0.50, 0.50, NULL),
  ('insiderpaper', 'news', 'western_media', 'Western news', 'en', 'US', 0.45, 0.45, NULL),
  ('France24_en', 'news', 'western_media', 'Mainstream France', 'en', 'FR', 0.75, 0.75, NULL),
  ('guardian', 'news', 'western_media', 'Mainstream UK', 'en', 'GB', 0.80, 0.80, NULL),
  ('bbcrussian', 'news', 'western_media', 'Mainstream UK', 'ru', 'GB', 0.75, 0.75, NULL),
  ('spiegelonline', 'news', 'western_media', 'Mainstream Germany', 'de', 'DE', 0.70, 0.70, NULL),
  ('AlArabiya', 'news', 'gulf', 'Saudi owned', 'ar', 'SA', 0.55, 0.55, NULL),
  ('tass_agency', 'news', 'russia', 'Russia state wire', 'ru', 'RU', 0.45, 0.45, NULL)
ON CONFLICT DO NOTHING;
