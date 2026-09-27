-- The factory's seeds carry the start of their event from the source (Polymarket
-- startTime or a game's gameStartTime, Kalshi occurrence_datetime, the calendar's
-- start), so no market is drafted on an event that already began and the market
-- closes before it (fix of 2026-09-27, markets 11433, 12453, 12456).
ALTER TABLE topic_seeds ADD COLUMN IF NOT EXISTS starts_at timestamptz;
