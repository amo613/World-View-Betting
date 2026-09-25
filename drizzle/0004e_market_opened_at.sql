-- The trade quote needs Market.opened_ts: depth decays from open to trading close
-- (programs/market apply_depth_decay), so the ticket's preview must know both ends.
-- Written by the engine sweep and the publish path; the execute route keeps the
-- account state (reserves, current_l) fresh after every trade.
ALTER TABLE markets ADD COLUMN IF NOT EXISTS opened_at timestamptz;
