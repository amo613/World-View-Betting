-- Faucet rate-limit ledger (spec 0004 AC-2). One row per successful grant; the
-- faucet route takes a per-user advisory lock and refuses a new grant inside the
-- cooldown window. Additive, safe to apply on the live schema.
CREATE TABLE IF NOT EXISTS "faucet_grants" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "user_id" text NOT NULL,
  "wallet" text NOT NULL,
  "usdc_e6" numeric(20, 0),
  "sol_lamports" numeric(20, 0),
  "tx_sig" text,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "faucet_grants_user_created_idx" ON "faucet_grants" ("user_id", "created_at" DESC);
