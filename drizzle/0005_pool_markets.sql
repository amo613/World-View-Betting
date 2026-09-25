-- Spec 0018 (parimutuel pool markets): the devnet reset. Every old market and
-- everything that depends on it is deleted (no archive, the engineer's decision),
-- the LP vault tables go, and the markets rows gain the pool columns. One
-- transaction: a missed dependent row fails the whole migration, nothing half done.
-- Run it with the engine stopped, then switch MARKET_PROGRAM_ID (Migration plan).
BEGIN;
--> statement-breakpoint
DELETE FROM chat_reports WHERE message_id IN (
  SELECT m.id FROM chat_messages m JOIN chat_rooms r ON r.id = m.room_id WHERE r.type = 'market'
);
--> statement-breakpoint
DELETE FROM chat_messages WHERE room_id IN (SELECT id FROM chat_rooms WHERE type = 'market');
--> statement-breakpoint
DELETE FROM chat_rooms WHERE type = 'market';
--> statement-breakpoint
DELETE FROM market_reports;
--> statement-breakpoint
DELETE FROM market_creation_grants;
--> statement-breakpoint
DELETE FROM claims;
--> statement-breakpoint
DELETE FROM refunds;
--> statement-breakpoint
DELETE FROM trades;
--> statement-breakpoint
DELETE FROM positions;
--> statement-breakpoint
DELETE FROM price_ticks;
--> statement-breakpoint
DELETE FROM resolution_attempts;
--> statement-breakpoint
DELETE FROM resolutions;
--> statement-breakpoint
DELETE FROM oracle_bindings;
--> statement-breakpoint
DELETE FROM market_outcomes;
--> statement-breakpoint
DELETE FROM markets;
--> statement-breakpoint
DELETE FROM market_drafts;
--> statement-breakpoint
DELETE FROM market_generation_runs;
--> statement-breakpoint
DELETE FROM creator_earnings;
--> statement-breakpoint
DELETE FROM sessions;
--> statement-breakpoint
DELETE FROM mirror_backlog;
--> statement-breakpoint
DELETE FROM sync_cursors;
--> statement-breakpoint
-- No vault (spec 0018 AC-10).
DROP TABLE IF EXISTS lp_events;
--> statement-breakpoint
DROP TABLE IF EXISTS lp_positions;
--> statement-breakpoint
DROP TABLE IF EXISTS vault_snapshots;
--> statement-breakpoint
DROP TYPE IF EXISTS lp_event_kind;
--> statement-breakpoint
-- The CPMM and exposure columns have no source any more.
ALTER TABLE markets
  DROP COLUMN IF EXISTS liquidity_param,
  DROP COLUMN IF EXISTS current_l,
  DROP COLUMN IF EXISTS e_max,
  DROP COLUMN IF EXISTS house_paid,
  DROP COLUMN IF EXISTS collateral_in,
  DROP COLUMN IF EXISTS p0_bps,
  DROP COLUMN IF EXISTS hold_kind;
--> statement-breakpoint
ALTER TABLE market_outcomes DROP COLUMN IF EXISTS pool_amount;
--> statement-breakpoint
-- Market.hold_kind of the pool program: an early halt still resolves, an admin hold
-- pauses the ladder (spec 0018 AC-6). The old enum was never written.
DROP TYPE IF EXISTS market_hold_kind;
--> statement-breakpoint
CREATE TYPE market_hold_kind AS ENUM ('early_halt', 'admin');
--> statement-breakpoint
ALTER TABLE markets
  ADD COLUMN IF NOT EXISTS hold_kind market_hold_kind,
  ADD COLUMN IF NOT EXISTS pool_amount numeric(20, 0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bonus_amount numeric(20, 0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS seed_shares numeric(20, 0),
  ADD COLUMN IF NOT EXISTS seed_cost numeric(20, 0),
  ADD COLUMN IF NOT EXISTS payout_mode smallint,
  ADD COLUMN IF NOT EXISTS win_pot numeric(20, 0),
  ADD COLUMN IF NOT EXISTS win_divisor numeric(20, 0),
  ADD COLUMN IF NOT EXISTS refund_pot numeric(20, 0),
  ADD COLUMN IF NOT EXISTS refund_divisor numeric(20, 0),
  ADD COLUMN IF NOT EXISTS seed_due numeric(20, 0);
--> statement-breakpoint
-- The fee's pool part replaces the LP part; protocol_fee is the platform part.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'trades' AND column_name = 'lp_fee') THEN
    ALTER TABLE trades RENAME COLUMN lp_fee TO pool_fee;
  END IF;
END $$;
--> statement-breakpoint
COMMIT;
--> statement-breakpoint
-- Outside the transaction: a new enum value is usable only once committed.
ALTER TYPE pricing_kind ADD VALUE IF NOT EXISTS 'dpm';
