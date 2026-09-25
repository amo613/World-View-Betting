-- V1 schema additions for specs 0007-0015 (additive to 0002 baseline + 0005 PostGIS).
-- Hand-written to match packages/db/src/schema.ts (the journal skips PostGIS/0001).
-- Idempotent enough for the statement-by-statement applier: ADD VALUE uses IF NOT
-- EXISTS, and the applier skips "already exists". Money is numeric(20,0).

-- Step 1: new enum types
CREATE TYPE "public"."resolution_attempt_result" AS ENUM('resolved', 'transient_failure', 'terminal_failure', 'held', 'voided');
--> statement-breakpoint
CREATE TYPE "public"."market_hold_kind" AS ENUM('flagged_review', 'suspended');
--> statement-breakpoint
CREATE TYPE "public"."draft_validation_status" AS ENUM('unvalidated', 'valid', 'invalid');
--> statement-breakpoint
CREATE TYPE "public"."draft_published_by" AS ENUM('system', 'admin', 'community');
--> statement-breakpoint
CREATE TYPE "public"."generation_run_status" AS ENUM('running', 'done', 'stopped_budget', 'error');
--> statement-breakpoint
CREATE TYPE "public"."template_aggregation" AS ENUM('latest', 'count', 'min', 'max', 'avg');
--> statement-breakpoint
CREATE TYPE "public"."feed_adapter_status" AS ENUM('live', 'planned', 'broken');
--> statement-breakpoint
CREATE TYPE "public"."report_status" AS ENUM('open', 'actioned', 'dismissed');
--> statement-breakpoint
CREATE TYPE "public"."lp_event_kind" AS ENUM('deposit', 'withdraw');
--> statement-breakpoint

-- Step 2: extend existing enums
ALTER TYPE "public"."refund_reason" ADD VALUE IF NOT EXISTS 'timeout_void';
--> statement-breakpoint
ALTER TYPE "public"."refund_reason" ADD VALUE IF NOT EXISTS 'feed_gap';
--> statement-breakpoint
ALTER TYPE "public"."moderation_target" ADD VALUE IF NOT EXISTS 'template';
--> statement-breakpoint
ALTER TYPE "public"."moderation_target" ADD VALUE IF NOT EXISTS 'region';
--> statement-breakpoint
ALTER TYPE "public"."moderation_target" ADD VALUE IF NOT EXISTS 'config';
--> statement-breakpoint
ALTER TYPE "public"."moderation_target" ADD VALUE IF NOT EXISTS 'treasury';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'unsuspend';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'unban';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'grant_admin';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'revoke_admin';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'withdraw_treasury';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'update_config';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'rotate_oracle';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'template_change';
--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE IF NOT EXISTS 'region_change';
--> statement-breakpoint

-- Step 3: new tables (FK-target order)
CREATE TABLE "market_generation_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"model" text,
	"seed_count" integer,
	"drafted_count" integer,
	"valid_count" integer,
	"published_count" integer,
	"rejected_count" integer,
	"reject_reasons" jsonb,
	"total_cost" numeric,
	"status" "generation_run_status" DEFAULT 'running' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_templates" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"slug" text NOT NULL UNIQUE,
	"category" text,
	"title_template" text NOT NULL,
	"description" text,
	"feed_source" text REFERENCES "feeds"("source"),
	"metric" text,
	"aggregation" "template_aggregation",
	"win_comparator" "win_comparator",
	"user_params" jsonb,
	"derived_params" jsonb,
	"min_horizon_secs" integer,
	"max_horizon_secs" integer,
	"min_trading_window_secs" integer,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "regions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"slug" text NOT NULL UNIQUE,
	"label" text,
	"geometry" jsonb,
	"applies_to" text
);
--> statement-breakpoint
CREATE TABLE "market_creation_grants" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"market_id" bigint REFERENCES "markets"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resolution_attempts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"market_id" bigint NOT NULL REFERENCES "markets"("id"),
	"attempt_no" integer NOT NULL,
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" "resolution_attempt_result" NOT NULL,
	"failure_kind" text,
	"observed_value" numeric,
	"observed_category" text,
	"detail" jsonb,
	"next_retry_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lp_positions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"user_id" text NOT NULL UNIQUE REFERENCES "users"("id"),
	"lp_shares" numeric(20, 0),
	"deposited_amount" numeric(20, 0),
	"position_pubkey" text,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lp_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"kind" "lp_event_kind" NOT NULL,
	"amount" numeric(20, 0),
	"lp_shares" numeric(20, 0),
	"tx_sig" text UNIQUE,
	"slot" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_reports" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"message_id" bigint NOT NULL REFERENCES "chat_messages"("id"),
	"reporter_user_id" text NOT NULL REFERENCES "users"("id"),
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "report_status" DEFAULT 'open' NOT NULL,
	"resolved_by" text REFERENCES "users"("id"),
	"resolution_action_id" bigint REFERENCES "moderation_actions"("id")
);
--> statement-breakpoint
CREATE TABLE "market_reports" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"market_id" bigint NOT NULL REFERENCES "markets"("id"),
	"reporter_user_id" text NOT NULL REFERENCES "users"("id"),
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "report_status" DEFAULT 'open' NOT NULL,
	"resolved_by" text REFERENCES "users"("id"),
	"resolution_action_id" bigint REFERENCES "moderation_actions"("id")
);
--> statement-breakpoint

-- Step 4: alter existing tables
ALTER TABLE "feeds" ADD COLUMN "adapter_status" "feed_adapter_status" DEFAULT 'planned' NOT NULL;
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "voided_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "hold_until" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "hold_kind" "market_hold_kind";
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "cost_basis_total" numeric(20, 0) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "lp_fee" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "cost_basis_removed" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "resolutions" ADD COLUMN "flagged" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "resolutions" ADD COLUMN "flag_reason" text;
--> statement-breakpoint
ALTER TABLE "resolutions" ADD COLUMN "void_reason" text;
--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_tx_sig_unique" UNIQUE ("tx_sig");
--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD COLUMN "detail" jsonb;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "validation_status" "draft_validation_status" DEFAULT 'unvalidated' NOT NULL;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "validation_errors" jsonb;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "dedup_hash" text;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "source_seed" jsonb;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "raw_prompt" text;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "raw_response" text;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "model_version" text;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "sampling_params" jsonb;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "gen_run_id" bigint REFERENCES "market_generation_runs"("id");
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "published_by" "draft_published_by";
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "intended_market_pubkey" text;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "publish_attempts" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "publish_error" text;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "template_id" bigint REFERENCES "market_templates"("id");
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "filled_params" jsonb;
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "creator_user_id" text REFERENCES "users"("id");
--> statement-breakpoint
ALTER TABLE "market_drafts" ADD COLUMN "resolved_binding" jsonb;
--> statement-breakpoint

-- Step 5: indexes
CREATE UNIQUE INDEX "resolution_attempts_market_attempt_uk" ON "resolution_attempts" ("market_id", "attempt_no");
--> statement-breakpoint
CREATE INDEX "resolution_attempts_next_retry_idx" ON "resolution_attempts" ("next_retry_at");
--> statement-breakpoint
CREATE INDEX "market_creation_grants_user_created_idx" ON "market_creation_grants" ("user_id", "created_at");
--> statement-breakpoint
CREATE INDEX "market_drafts_dedup_idx" ON "market_drafts" ("dedup_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_reports_message_reporter_uk" ON "chat_reports" ("message_id", "reporter_user_id");
--> statement-breakpoint
CREATE INDEX "chat_reports_status_idx" ON "chat_reports" ("status");
--> statement-breakpoint
CREATE UNIQUE INDEX "market_reports_market_reporter_uk" ON "market_reports" ("market_id", "reporter_user_id");
--> statement-breakpoint
CREATE INDEX "market_reports_status_idx" ON "market_reports" ("status");
