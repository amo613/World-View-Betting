CREATE TYPE "public"."chat_room_type" AS ENUM('global', 'market');--> statement-breakpoint
CREATE TYPE "public"."draft_status" AS ENUM('pending', 'approved', 'rejected', 'published');--> statement-breakpoint
CREATE TYPE "public"."instability_trend" AS ENUM('up', 'down', 'stable');--> statement-breakpoint
CREATE TYPE "public"."market_status" AS ENUM('open', 'suspended', 'closed', 'resolved', 'voided');--> statement-breakpoint
CREATE TYPE "public"."moderation_action" AS ENUM('suspend', 'close', 'void', 'delete', 'ban', 'approve', 'reject');--> statement-breakpoint
CREATE TYPE "public"."moderation_target" AS ENUM('market', 'message', 'user', 'draft');--> statement-breakpoint
CREATE TYPE "public"."news_category" AS ENUM('world', 'tech', 'finance', 'commodity', 'energy', 'good');--> statement-breakpoint
CREATE TYPE "public"."pricing_kind" AS ENUM('lmsr', 'pot');--> statement-breakpoint
CREATE TYPE "public"."refund_reason" AS ENUM('oracle_failure', 'void_non_resolvable', 'admin_void', 'ambiguous_resolution');--> statement-breakpoint
CREATE TYPE "public"."trade_side" AS ENUM('buy', 'sell');--> statement-breakpoint
CREATE TYPE "public"."win_comparator" AS ENUM('gt', 'gte', 'lt', 'lte', 'range', 'category');--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chat_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"room_id" bigint NOT NULL,
	"user_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"deleted_by" text
);
--> statement-breakpoint
CREATE TABLE "chat_rooms" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chat_rooms_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"type" "chat_room_type" NOT NULL,
	"market_id" bigint
);
--> statement-breakpoint
CREATE TABLE "claims" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "claims_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"market_id" bigint NOT NULL,
	"user_id" text NOT NULL,
	"outcome_index" smallint NOT NULL,
	"shares_redeemed" numeric(20, 0),
	"payout_amount" numeric(20, 0),
	"tx_sig" text NOT NULL,
	"slot" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claims_tx_sig_unique" UNIQUE("tx_sig")
);
--> statement-breakpoint
CREATE TABLE "country_instability" (
	"country" text PRIMARY KEY NOT NULL,
	"score" numeric,
	"trend" "instability_trend",
	"sub_u" numeric,
	"sub_c" numeric,
	"sub_s" numeric,
	"sub_i" numeric,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "creator_earnings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"total_earned" numeric(20, 0) DEFAULT '0' NOT NULL,
	"claimable" numeric(20, 0) DEFAULT '0' NOT NULL,
	"claimed" numeric(20, 0) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "feed_samples" (
	"time" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"metric" text,
	"value" numeric,
	"category" text,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"raw" jsonb
);
--> statement-breakpoint
CREATE TABLE "feeds" (
	"source" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"base_url" text,
	"needs_key" boolean DEFAULT false NOT NULL,
	"commercial_ok" boolean DEFAULT true NOT NULL,
	"category" text,
	"default_poll_interval_secs" integer
);
--> statement-breakpoint
CREATE TABLE "market_drafts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "market_drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"question" text NOT NULL,
	"category" text,
	"proposed_binding" jsonb,
	"proposed_outcomes" jsonb,
	"proposed_location" jsonb,
	"proposed_resolve_at" timestamp with time zone,
	"status" "draft_status" DEFAULT 'pending' NOT NULL,
	"gen_model" text,
	"gen_cost" numeric,
	"reviewed_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_outcomes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "market_outcomes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"market_id" bigint NOT NULL,
	"outcome_index" smallint NOT NULL,
	"label" text NOT NULL,
	"current_price" numeric,
	"pool_amount" numeric(20, 0),
	"win_comparator" "win_comparator",
	"win_lo" numeric,
	"win_hi" numeric,
	"win_category" text
);
--> statement-breakpoint
CREATE TABLE "markets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "markets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"market_pubkey" text,
	"market_id" numeric(20, 0),
	"creator_user_id" text,
	"is_ai" boolean DEFAULT false NOT NULL,
	"question" text NOT NULL,
	"description" text,
	"category" text,
	"status" "market_status" DEFAULT 'open' NOT NULL,
	"outcome_count" smallint NOT NULL,
	"winning_outcome_index" smallint,
	"pricing_kind" "pricing_kind" NOT NULL,
	"liquidity_param" numeric(20, 0),
	"collateral_mint" text,
	"total_volume" numeric(20, 0) DEFAULT '0' NOT NULL,
	"fee_accrued" numeric(20, 0) DEFAULT '0' NOT NULL,
	"protocol_fee_bps" integer,
	"creator_fee_bps" integer,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"region" text,
	"trading_closes_at" timestamp with time zone,
	"resolve_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"chain_synced_at" timestamp with time zone,
	CONSTRAINT "markets_market_pubkey_unique" UNIQUE("market_pubkey"),
	CONSTRAINT "markets_market_id_unique" UNIQUE("market_id"),
	CONSTRAINT "markets_outcome_count_range" CHECK ("markets"."outcome_count" between 2 and 8)
);
--> statement-breakpoint
CREATE TABLE "moderation_actions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "moderation_actions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"actor_user_id" text NOT NULL,
	"target_type" "moderation_target" NOT NULL,
	"target_id" text,
	"action" "moderation_action" NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "news_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "news_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"url" text NOT NULL,
	"source" text,
	"category" "news_category",
	"headline" text NOT NULL,
	"summary" text,
	"published_at" timestamp with time zone,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"region" text,
	"country" text,
	"sentiment" numeric,
	"raw" jsonb,
	CONSTRAINT "news_items_url_unique" UNIQUE("url")
);
--> statement-breakpoint
CREATE TABLE "oracle_bindings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "oracle_bindings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"market_id" bigint NOT NULL,
	"feed_source" text,
	"metric" text,
	"params" jsonb,
	"resolution_window_secs" integer,
	"binding_hash" text,
	"canonical_payload" jsonb,
	"last_observed_value" numeric,
	"last_observed_at" timestamp with time zone,
	CONSTRAINT "oracle_bindings_market_id_unique" UNIQUE("market_id")
);
--> statement-breakpoint
CREATE TABLE "positions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "positions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"market_id" bigint NOT NULL,
	"user_id" text NOT NULL,
	"outcome_index" smallint NOT NULL,
	"shares" numeric(20, 0),
	"cost_basis" numeric(20, 0),
	"position_pubkey" text,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "price_ticks" (
	"time" timestamp with time zone NOT NULL,
	"market_id" bigint NOT NULL,
	"outcome_index" smallint NOT NULL,
	"price" numeric,
	"slot" bigint
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "refunds_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"market_id" bigint NOT NULL,
	"user_id" text NOT NULL,
	"amount" numeric(20, 0),
	"reason" "refund_reason",
	"tx_sig" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resolutions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "resolutions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"market_id" bigint NOT NULL,
	"winning_outcome_index" smallint,
	"observed_value" numeric,
	"observed_category" text,
	"observed_at" timestamp with time zone,
	"feed_sample_ref" jsonb,
	"oracle_pubkey" text,
	"oracle_signature" text,
	"signed_payload" jsonb,
	"resolved_at" timestamp with time zone,
	"tx_sig" text,
	"notes" text,
	CONSTRAINT "resolutions_market_id_unique" UNIQUE("market_id")
);
--> statement-breakpoint
CREATE TABLE "sync_cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"last_slot" bigint,
	"last_sig" text,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "trades" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "trades_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"market_id" bigint NOT NULL,
	"user_id" text NOT NULL,
	"outcome_index" smallint NOT NULL,
	"side" "trade_side" NOT NULL,
	"shares" numeric(20, 0),
	"cost" numeric(20, 0),
	"protocol_fee" numeric(20, 0),
	"creator_fee" numeric(20, 0),
	"price" numeric,
	"tx_sig" text NOT NULL,
	"slot" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trades_tx_sig_unique" UNIQUE("tx_sig")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"wallet_pubkey" text NOT NULL,
	"handle" text,
	"avatar_url" text,
	"is_admin" boolean DEFAULT false NOT NULL,
	"is_banned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_wallet_pubkey_unique" UNIQUE("wallet_pubkey"),
	CONSTRAINT "users_handle_unique" UNIQUE("handle")
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_room_id_chat_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."chat_rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_rooms" ADD CONSTRAINT "chat_rooms_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD CONSTRAINT "creator_earnings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_samples" ADD CONSTRAINT "feed_samples_source_feeds_source_fk" FOREIGN KEY ("source") REFERENCES "public"."feeds"("source") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_drafts" ADD CONSTRAINT "market_drafts_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_outcomes" ADD CONSTRAINT "market_outcomes_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "markets" ADD CONSTRAINT "markets_creator_user_id_users_id_fk" FOREIGN KEY ("creator_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_items" ADD CONSTRAINT "news_items_source_feeds_source_fk" FOREIGN KEY ("source") REFERENCES "public"."feeds"("source") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oracle_bindings" ADD CONSTRAINT "oracle_bindings_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oracle_bindings" ADD CONSTRAINT "oracle_bindings_feed_source_feeds_source_fk" FOREIGN KEY ("feed_source") REFERENCES "public"."feeds"("source") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolutions" ADD CONSTRAINT "resolutions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_rooms_type_market_uk" ON "chat_rooms" USING btree ("type","market_id");--> statement-breakpoint
CREATE UNIQUE INDEX "market_outcomes_market_outcome_uk" ON "market_outcomes" USING btree ("market_id","outcome_index");--> statement-breakpoint
CREATE INDEX "markets_status_idx" ON "markets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "markets_resolve_at_idx" ON "markets" USING btree ("resolve_at");--> statement-breakpoint
CREATE INDEX "news_items_published_idx" ON "news_items" USING btree ("published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "news_items_category_published_idx" ON "news_items" USING btree ("category","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "positions_market_user_outcome_uk" ON "positions" USING btree ("market_id","user_id","outcome_index");--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS timescaledb;
--> statement-breakpoint
SELECT create_hypertable('price_ticks', 'time', if_not_exists => TRUE, migrate_data => TRUE);
--> statement-breakpoint
SELECT create_hypertable('feed_samples', 'time', if_not_exists => TRUE, migrate_data => TRUE);
--> statement-breakpoint
ALTER TABLE "price_ticks" SET (timescaledb.compress, timescaledb.compress_segmentby = 'market_id', timescaledb.compress_orderby = 'time DESC');
--> statement-breakpoint
ALTER TABLE "feed_samples" SET (timescaledb.compress, timescaledb.compress_segmentby = 'source', timescaledb.compress_orderby = 'time DESC');
--> statement-breakpoint
SELECT add_compression_policy('price_ticks', INTERVAL '7 days');
--> statement-breakpoint
SELECT add_compression_policy('feed_samples', INTERVAL '7 days');
--> statement-breakpoint
SELECT add_retention_policy('price_ticks', INTERVAL '180 days');
--> statement-breakpoint
SELECT add_retention_policy('feed_samples', INTERVAL '180 days');
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "price_ticks_dedup_uk" ON "price_ticks" ("market_id", "outcome_index", "slot", "time");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "chat_rooms_single_global_uk" ON "chat_rooms" ("type") WHERE "type" = 'global';
--> statement-breakpoint
INSERT INTO "chat_rooms" ("type") VALUES ('global') ON CONFLICT DO NOTHING;
