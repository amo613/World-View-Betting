-- Spec 0019 AC-32: the mirror of the program's exit orders, written from the
-- ExitOrderPlaced, ExitOrderCancelled and ExitOrderExecuted events.
CREATE TABLE IF NOT EXISTS exit_orders (
  market_id bigint NOT NULL REFERENCES markets(id),
  wallet_pubkey text NOT NULL,
  outcome_index smallint NOT NULL,
  direction smallint NOT NULL,
  trigger_bps integer NOT NULL,
  shares numeric(20, 0) NOT NULL,
  min_payout numeric(20, 0) NOT NULL,
  status text NOT NULL DEFAULT 'open',
  payout numeric(20, 0),
  tx_sig text,
  slot bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (market_id, wallet_pubkey, outcome_index, direction)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS exit_orders_wallet ON exit_orders (wallet_pubkey, status);
