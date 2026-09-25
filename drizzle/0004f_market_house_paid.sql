-- The trade quote's house limit check needs Market.house_paid: the program's
-- exposure is house_paid + the worst case obligation (utils/vault.rs exposure), so
-- the ticket can only refuse exactly what the program refuses when it has both.
-- Written by the engine sweep and publish path and by the execute route after a trade.
ALTER TABLE markets ADD COLUMN IF NOT EXISTS house_paid numeric(20, 0) NOT NULL DEFAULT 0;
