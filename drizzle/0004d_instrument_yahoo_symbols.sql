-- Spec 0016 market sources: three crypto Yahoo symbols in the 0004b seed answer 404
-- (Yahoo suffixes the CoinMarketCap id for these); verified 2026-09-22 against
-- query2.finance.yahoo.com. Idempotent.
UPDATE "instruments" SET "yahoo_symbol" = 'APT21794-USD' WHERE "symbol" = 'aptos' AND "yahoo_symbol" = 'APT-USD';
--> statement-breakpoint
UPDATE "instruments" SET "yahoo_symbol" = 'SUI20947-USD' WHERE "symbol" = 'sui' AND "yahoo_symbol" = 'SUI-USD';
--> statement-breakpoint
UPDATE "instruments" SET "yahoo_symbol" = 'UNI7083-USD' WHERE "symbol" = 'uniswap' AND "yahoo_symbol" = 'UNI-USD';
