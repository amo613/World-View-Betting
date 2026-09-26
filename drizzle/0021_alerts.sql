-- Spec 0019 AC-23 to AC-25: watchlists with alert lines, follows, watch areas, the
-- in app inbox, web push subscriptions, Telegram links and the alert cursors.
CREATE TABLE IF NOT EXISTS watchlist (
  user_id text NOT NULL REFERENCES users(id),
  market_id bigint NOT NULL REFERENCES markets(id),
  chance_above_bps integer,
  chance_below_bps integer,
  notify_close boolean NOT NULL DEFAULT true,
  notify_resolved boolean NOT NULL DEFAULT true,
  last_chance_bps integer,
  close_notified boolean NOT NULL DEFAULT false,
  resolved_notified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, market_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS follows (
  user_id text NOT NULL REFERENCES users(id),
  wallet text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, wallet)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS follows_wallet_idx ON follows (wallet);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS watch_areas (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  name text NOT NULL,
  shape jsonb NOT NULL,
  layers text[] NOT NULL DEFAULT '{}',
  markets boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS watch_areas_user_idx ON watch_areas (user_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  url text,
  market_id text,
  dedup text,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedup_uk ON notifications (user_id, dedup) WHERE dedup IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS telegram_links (
  user_id text PRIMARY KEY REFERENCES users(id),
  chat_id bigint,
  code text UNIQUE,
  code_expires_at timestamptz,
  linked_at timestamptz
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS alert_cursors (
  name text PRIMARY KEY,
  value bigint NOT NULL
);
