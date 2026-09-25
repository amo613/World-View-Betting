-- Spec 0016, migration 0004a: enum values only. Postgres cannot add an enum value
-- and use it in the same transaction, so these run before 0004b. Idempotent.
ALTER TYPE "public"."pricing_kind" ADD VALUE IF NOT EXISTS 'cpmm';
--> statement-breakpoint
ALTER TYPE "public"."lp_event_kind" ADD VALUE IF NOT EXISTS 'claim_fees';
