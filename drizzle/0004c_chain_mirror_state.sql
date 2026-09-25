-- Spec 0016 slice 4 (chain mirror): the account state the market and vault DTOs
-- render, mirrored by the engine sweep and the submit path. `liquidity_param`
-- holds l0 and `market_outcomes.pool_amount` holds the outcome's CPMM reserve
-- (existing columns, now documented); the rest are new. Idempotent.
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "current_l" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "e_max" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "collateral_in" numeric(20, 0) NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "creator_pubkey" text;
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "p0_bps" smallint;
--> statement-breakpoint
ALTER TABLE "market_outcomes" ADD COLUMN IF NOT EXISTS "shares_out" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN IF NOT EXISTS "cost_basis" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "cost_basis" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "vault_snapshots" ADD COLUMN IF NOT EXISTS "cum_house_pnl" numeric(20, 0) NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "vault_snapshots" ADD COLUMN IF NOT EXISTS "lock_seconds" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "vault_snapshots" ADD COLUMN IF NOT EXISTS "min_deposit_usd" numeric(20, 0) NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trades_market_created_idx" ON "trades" ("market_id", "created_at");
