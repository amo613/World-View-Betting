-- Spec 0016, migration 0004b: the DB first target schema. Hand-written to match
-- packages/db/src/schema.ts and applied statement by statement by scripts/migrate.ts
-- (idempotent: IF NOT EXISTS everywhere, and the applier skips "already exists").
-- Railway's managed Postgres has no TimescaleDB or PostGIS, so history tables are
-- plain tables with time indexes and geometry is lat/lon with btree indexes.
-- Requires 0004a (the 'cpmm' and 'claim_fees' enum values) to have run first.

-- Step 1: new tables
CREATE TABLE IF NOT EXISTS "instruments" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "symbol" text NOT NULL UNIQUE,
  "yahoo_symbol" text NOT NULL,
  "google_symbol" text NOT NULL,
  "binance_symbol" text,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "exchange" text NOT NULL,
  "exchange_lat" numeric(9, 6) NOT NULL,
  "exchange_lon" numeric(9, 6) NOT NULL,
  "tier" smallint NOT NULL DEFAULT 2,
  "active" boolean NOT NULL DEFAULT true,
  CONSTRAINT "instruments_kind_check" CHECK ("kind" in ('stock','crypto'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "quotes" (
  "time" timestamptz NOT NULL,
  "instrument_id" bigint NOT NULL REFERENCES "instruments"("id"),
  "price" numeric(20, 8) NOT NULL,
  "prev_close" numeric(20, 8),
  "source" text NOT NULL,
  "sources_agreeing" smallint NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "quotes_instrument_time_uk" ON "quotes" ("instrument_id", "time");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotes_instrument_time_idx" ON "quotes" ("instrument_id", "time" DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "map_events_latest" (
  "layer" text NOT NULL,
  "event_key" text NOT NULL,
  "name" text NOT NULL,
  "latitude" numeric(9, 6) NOT NULL,
  "longitude" numeric(9, 6) NOT NULL,
  "country" text,
  "props" jsonb NOT NULL,
  "observed_at" timestamptz NOT NULL,
  "expires_at" timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "map_events_latest_pk" ON "map_events_latest" ("layer", "event_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "map_events_latest_layer_observed_idx" ON "map_events_latest" ("layer", "observed_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "map_events_latest_layer_geo_idx" ON "map_events_latest" ("layer", "latitude", "longitude");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "map_events_latest_country_layer_idx" ON "map_events_latest" ("country", "layer");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "map_events" (
  "time" timestamptz NOT NULL,
  "layer" text NOT NULL,
  "event_key" text NOT NULL,
  "latitude" numeric(9, 6) NOT NULL,
  "longitude" numeric(9, 6) NOT NULL,
  "country" text,
  "props" jsonb
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "map_events_layer_key_time_uk" ON "map_events" ("layer", "event_key", "time");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "map_events_layer_time_idx" ON "map_events" ("layer", "time" DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "country_briefs" (
  "country" text PRIMARY KEY,
  "brief" jsonb NOT NULL,
  "computed_at" timestamptz NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "feed_jobs" (
  "job" text PRIMARY KEY,
  "layer" text,
  "source" text REFERENCES "feeds"("source"),
  "interval_secs" integer NOT NULL,
  "last_run_at" timestamptz,
  "last_success_at" timestamptz,
  "last_error" text,
  "last_count" integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "api_budgets" (
  "provider" text NOT NULL,
  "period" timestamptz NOT NULL,
  "used" integer NOT NULL DEFAULT 0,
  "cap" integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "api_budgets_pk" ON "api_budgets" ("provider", "period");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vault_snapshots" (
  "time" timestamptz PRIMARY KEY,
  "nav_usd" numeric(20, 0) NOT NULL,
  "owned_liquidity_usd" numeric(20, 0) NOT NULL,
  "total_shares" numeric(20, 0) NOT NULL,
  "fee_pool_usd" numeric(20, 0) NOT NULL DEFAULT 0,
  "acc_fee_per_share" numeric(40, 0) NOT NULL DEFAULT 0,
  "open_exposure_usd" numeric(20, 0) NOT NULL DEFAULT 0,
  "total_locked_usd" numeric(20, 0) NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sessions" (
  "session_pubkey" text PRIMARY KEY,
  "wallet_pubkey" text NOT NULL,
  "expires_ts" bigint NOT NULL,
  "max_spend_e6" numeric(20, 0) NOT NULL,
  "spent_e6" numeric(20, 0) NOT NULL DEFAULT 0,
  "sol_lamports" bigint,
  "revoked_at" timestamptz,
  "created_tx_sig" text,
  "slot" bigint,
  "updated_at" timestamptz
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_wallet_idx" ON "sessions" ("wallet_pubkey");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mirror_backlog" (
  "tx_sig" text PRIMARY KEY,
  "kind" text,
  "first_seen_at" timestamptz NOT NULL DEFAULT now(),
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text
);
--> statement-breakpoint

-- Step 2: mirror rows are keyed by wallet (add nullable, back fill, then require)
ALTER TABLE "positions" ADD COLUMN IF NOT EXISTS "wallet_pubkey" text;
--> statement-breakpoint
UPDATE "positions" p SET "wallet_pubkey" = u."wallet_pubkey" FROM "users" u WHERE p."user_id" = u."id" AND p."wallet_pubkey" IS NULL;
--> statement-breakpoint
ALTER TABLE "positions" ALTER COLUMN "wallet_pubkey" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "positions" ALTER COLUMN "user_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "positions" ADD COLUMN IF NOT EXISTS "slot" bigint;
--> statement-breakpoint
DROP INDEX IF EXISTS "positions_market_user_outcome_uk";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "positions_market_wallet_outcome_uk" ON "positions" ("market_id", "wallet_pubkey", "outcome_index");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "positions_wallet_idx" ON "positions" ("wallet_pubkey");
--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "wallet_pubkey" text;
--> statement-breakpoint
UPDATE "trades" t SET "wallet_pubkey" = u."wallet_pubkey" FROM "users" u WHERE t."user_id" = u."id" AND t."wallet_pubkey" IS NULL;
--> statement-breakpoint
ALTER TABLE "trades" ALTER COLUMN "wallet_pubkey" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "trades" ALTER COLUMN "user_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "prices_after" jsonb;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trades_market_slot_idx" ON "trades" ("market_id", "slot");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trades_wallet_created_idx" ON "trades" ("wallet_pubkey", "created_at" DESC);
--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN IF NOT EXISTS "wallet_pubkey" text;
--> statement-breakpoint
UPDATE "claims" c SET "wallet_pubkey" = u."wallet_pubkey" FROM "users" u WHERE c."user_id" = u."id" AND c."wallet_pubkey" IS NULL;
--> statement-breakpoint
ALTER TABLE "claims" ALTER COLUMN "wallet_pubkey" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "claims" ALTER COLUMN "user_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "wallet_pubkey" text;
--> statement-breakpoint
UPDATE "refunds" r SET "wallet_pubkey" = u."wallet_pubkey" FROM "users" u WHERE r."user_id" = u."id" AND r."wallet_pubkey" IS NULL;
--> statement-breakpoint
ALTER TABLE "refunds" ALTER COLUMN "wallet_pubkey" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "refunds" ALTER COLUMN "user_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "slot" bigint;
--> statement-breakpoint
ALTER TABLE "lp_positions" ADD COLUMN IF NOT EXISTS "wallet_pubkey" text;
--> statement-breakpoint
UPDATE "lp_positions" l SET "wallet_pubkey" = u."wallet_pubkey" FROM "users" u WHERE l."user_id" = u."id" AND l."wallet_pubkey" IS NULL;
--> statement-breakpoint
ALTER TABLE "lp_positions" ALTER COLUMN "wallet_pubkey" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "lp_positions" DROP CONSTRAINT IF EXISTS "lp_positions_user_id_unique";
--> statement-breakpoint
ALTER TABLE "lp_positions" ALTER COLUMN "user_id" DROP NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lp_positions_wallet_pubkey_unique" ON "lp_positions" ("wallet_pubkey");
--> statement-breakpoint
ALTER TABLE "lp_positions" ADD COLUMN IF NOT EXISTS "principal_e6" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "lp_positions" ADD COLUMN IF NOT EXISTS "fee_checkpoint" numeric(40, 0);
--> statement-breakpoint
ALTER TABLE "lp_positions" ADD COLUMN IF NOT EXISTS "fees_claimed_e6" numeric(20, 0);
--> statement-breakpoint
ALTER TABLE "lp_positions" ADD COLUMN IF NOT EXISTS "unlock_ts" bigint;
--> statement-breakpoint
ALTER TABLE "lp_positions" ADD COLUMN IF NOT EXISTS "slot" bigint;
--> statement-breakpoint
ALTER TABLE "lp_events" ADD COLUMN IF NOT EXISTS "wallet_pubkey" text;
--> statement-breakpoint
UPDATE "lp_events" l SET "wallet_pubkey" = u."wallet_pubkey" FROM "users" u WHERE l."user_id" = u."id" AND l."wallet_pubkey" IS NULL;
--> statement-breakpoint
ALTER TABLE "lp_events" ALTER COLUMN "wallet_pubkey" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "lp_events" ALTER COLUMN "user_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "lp_events" ADD COLUMN IF NOT EXISTS "fees_paid" numeric(20, 0);
--> statement-breakpoint

-- Step 3: markets, outcomes, news
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "country" text;
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "instrument_id" bigint REFERENCES "instruments"("id");
--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN IF NOT EXISTS "slot" bigint;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "markets_country_status_idx" ON "markets" ("country", "status");
--> statement-breakpoint
ALTER TABLE "market_outcomes" ADD COLUMN IF NOT EXISTS "slot" bigint;
--> statement-breakpoint
ALTER TABLE "news_items" ADD COLUMN IF NOT EXISTS "sentiment_label" text;
--> statement-breakpoint
ALTER TABLE "news_items" ADD CONSTRAINT "news_items_sentiment_label_check" CHECK ("sentiment_label" is null or "sentiment_label" in ('positive','neutral','negative'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "news_items_country_published_idx" ON "news_items" ("country", "published_at" DESC);
--> statement-breakpoint

-- Step 4: feed sources the new jobs reference (news_items.source and feed_jobs.source)
INSERT INTO "feeds" ("source", "name", "base_url", "needs_key", "commercial_ok", "category", "default_poll_interval_secs", "adapter_status") VALUES
  ('google_news', 'Google News RSS', 'https://news.google.com/rss', false, true, 'news', 900, 'live'),
  ('webz', 'webz.io News API Lite', 'https://api.webz.io/newsApiLite', true, true, 'news', 86400, 'live'),
  ('rss', 'World news RSS feeds', NULL, false, true, 'news', 300, 'live'),
  ('finnhub', 'Finnhub', 'https://finnhub.io/api/v1', true, true, 'finance', 60, 'live'),
  ('yahoo_finance', 'Yahoo Finance', 'https://query1.finance.yahoo.com', false, true, 'finance', 300, 'live'),
  ('google_finance', 'Google Finance quote page', 'https://www.google.com/finance', false, true, 'finance', 600, 'live'),
  ('eonet', 'NASA EONET', 'https://eonet.gsfc.nasa.gov/api/v3', false, true, 'hazards', 600, 'live'),
  ('open_meteo_aq', 'Open Meteo air quality', 'https://air-quality-api.open-meteo.com/v1', false, true, 'environment', 1800, 'live'),
  ('aisstream', 'AISStream', 'wss://stream.aisstream.io/v0/stream', true, true, 'maritime', 5, 'live'),
  ('adsb_lol', 'adsb.lol', 'https://api.adsb.lol/v2', false, true, 'aviation', 20, 'live'),
  ('cameras', 'Public traffic cameras', NULL, false, true, 'cameras', 86400, 'live')
ON CONFLICT ("source") DO NOTHING;
--> statement-breakpoint

-- Step 5: the curated instrument universe (about 60 stocks, 30 crypto). Stocks pin
-- to their exchange; crypto pins to one of eight fixed ring points on the equator,
-- chosen by hashtext(symbol) so the layout is stable and needs no geocoding.
INSERT INTO "instruments" ("symbol", "yahoo_symbol", "google_symbol", "binance_symbol", "name", "kind", "exchange", "exchange_lat", "exchange_lon", "tier") VALUES
  ('NVDA','NVDA','NVDA:NASDAQ',NULL,'NVIDIA','stock','NASDAQ',40.758000,-73.985500,1),
  ('AAPL','AAPL','AAPL:NASDAQ',NULL,'Apple','stock','NASDAQ',40.758000,-73.985500,1),
  ('MSFT','MSFT','MSFT:NASDAQ',NULL,'Microsoft','stock','NASDAQ',40.758000,-73.985500,1),
  ('AMZN','AMZN','AMZN:NASDAQ',NULL,'Amazon','stock','NASDAQ',40.758000,-73.985500,1),
  ('GOOGL','GOOGL','GOOGL:NASDAQ',NULL,'Alphabet','stock','NASDAQ',40.758000,-73.985500,1),
  ('META','META','META:NASDAQ',NULL,'Meta Platforms','stock','NASDAQ',40.758000,-73.985500,1),
  ('TSLA','TSLA','TSLA:NASDAQ',NULL,'Tesla','stock','NASDAQ',40.758000,-73.985500,1),
  ('AVGO','AVGO','AVGO:NASDAQ',NULL,'Broadcom','stock','NASDAQ',40.758000,-73.985500,1),
  ('BRK.B','BRK-B','BRK.B:NYSE',NULL,'Berkshire Hathaway','stock','NYSE',40.706900,-74.011300,1),
  ('JPM','JPM','JPM:NYSE',NULL,'JPMorgan Chase','stock','NYSE',40.706900,-74.011300,1),
  ('V','V','V:NYSE',NULL,'Visa','stock','NYSE',40.706900,-74.011300,1),
  ('LLY','LLY','LLY:NYSE',NULL,'Eli Lilly','stock','NYSE',40.706900,-74.011300,1),
  ('UNH','UNH','UNH:NYSE',NULL,'UnitedHealth','stock','NYSE',40.706900,-74.011300,1),
  ('XOM','XOM','XOM:NYSE',NULL,'Exxon Mobil','stock','NYSE',40.706900,-74.011300,1),
  ('MA','MA','MA:NYSE',NULL,'Mastercard','stock','NYSE',40.706900,-74.011300,1),
  ('COST','COST','COST:NASDAQ',NULL,'Costco','stock','NASDAQ',40.758000,-73.985500,1),
  ('HD','HD','HD:NYSE',NULL,'Home Depot','stock','NYSE',40.706900,-74.011300,1),
  ('PG','PG','PG:NYSE',NULL,'Procter and Gamble','stock','NYSE',40.706900,-74.011300,1),
  ('JNJ','JNJ','JNJ:NYSE',NULL,'Johnson and Johnson','stock','NYSE',40.706900,-74.011300,1),
  ('ABBV','ABBV','ABBV:NYSE',NULL,'AbbVie','stock','NYSE',40.706900,-74.011300,1),
  ('BAC','BAC','BAC:NYSE',NULL,'Bank of America','stock','NYSE',40.706900,-74.011300,1),
  ('NFLX','NFLX','NFLX:NASDAQ',NULL,'Netflix','stock','NASDAQ',40.758000,-73.985500,1),
  ('CRM','CRM','CRM:NYSE',NULL,'Salesforce','stock','NYSE',40.706900,-74.011300,1),
  ('ORCL','ORCL','ORCL:NYSE',NULL,'Oracle','stock','NYSE',40.706900,-74.011300,1),
  ('KO','KO','KO:NYSE',NULL,'Coca Cola','stock','NYSE',40.706900,-74.011300,1),
  ('CVX','CVX','CVX:NYSE',NULL,'Chevron','stock','NYSE',40.706900,-74.011300,1),
  ('AMD','AMD','AMD:NASDAQ',NULL,'AMD','stock','NASDAQ',40.758000,-73.985500,1),
  ('MRK','MRK','MRK:NYSE',NULL,'Merck','stock','NYSE',40.706900,-74.011300,1),
  ('PEP','PEP','PEP:NASDAQ',NULL,'PepsiCo','stock','NASDAQ',40.758000,-73.985500,1),
  ('WMT','WMT','WMT:NYSE',NULL,'Walmart','stock','NYSE',40.706900,-74.011300,1),
  ('ADBE','ADBE','ADBE:NASDAQ',NULL,'Adobe','stock','NASDAQ',40.758000,-73.985500,2),
  ('CSCO','CSCO','CSCO:NASDAQ',NULL,'Cisco','stock','NASDAQ',40.758000,-73.985500,2),
  ('TMO','TMO','TMO:NYSE',NULL,'Thermo Fisher','stock','NYSE',40.706900,-74.011300,2),
  ('MCD','MCD','MCD:NYSE',NULL,'McDonalds','stock','NYSE',40.706900,-74.011300,2),
  ('ACN','ACN','ACN:NYSE',NULL,'Accenture','stock','NYSE',40.706900,-74.011300,2),
  ('LIN','LIN','LIN:NASDAQ',NULL,'Linde','stock','NASDAQ',40.758000,-73.985500,2),
  ('ABT','ABT','ABT:NYSE',NULL,'Abbott','stock','NYSE',40.706900,-74.011300,2),
  ('DIS','DIS','DIS:NYSE',NULL,'Walt Disney','stock','NYSE',40.706900,-74.011300,2),
  ('WFC','WFC','WFC:NYSE',NULL,'Wells Fargo','stock','NYSE',40.706900,-74.011300,2),
  ('INTC','INTC','INTC:NASDAQ',NULL,'Intel','stock','NASDAQ',40.758000,-73.985500,2),
  ('QCOM','QCOM','QCOM:NASDAQ',NULL,'Qualcomm','stock','NASDAQ',40.758000,-73.985500,2),
  ('TXN','TXN','TXN:NASDAQ',NULL,'Texas Instruments','stock','NASDAQ',40.758000,-73.985500,2),
  ('IBM','IBM','IBM:NYSE',NULL,'IBM','stock','NYSE',40.706900,-74.011300,2),
  ('GS','GS','GS:NYSE',NULL,'Goldman Sachs','stock','NYSE',40.706900,-74.011300,2),
  ('MS','MS','MS:NYSE',NULL,'Morgan Stanley','stock','NYSE',40.706900,-74.011300,2),
  ('CAT','CAT','CAT:NYSE',NULL,'Caterpillar','stock','NYSE',40.706900,-74.011300,2),
  ('BA','BA','BA:NYSE',NULL,'Boeing','stock','NYSE',40.706900,-74.011300,2),
  ('GE','GE','GE:NYSE',NULL,'GE Aerospace','stock','NYSE',40.706900,-74.011300,2),
  ('NKE','NKE','NKE:NYSE',NULL,'Nike','stock','NYSE',40.706900,-74.011300,2),
  ('PFE','PFE','PFE:NYSE',NULL,'Pfizer','stock','NYSE',40.706900,-74.011300,2),
  ('ASML','ASML','ASML:NASDAQ',NULL,'ASML (ADR)','stock','NASDAQ',40.758000,-73.985500,2),
  ('SAP','SAP','SAP:NYSE',NULL,'SAP (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('NVO','NVO','NVO:NYSE',NULL,'Novo Nordisk (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('TM','TM','TM:NYSE',NULL,'Toyota (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('SHEL','SHEL','SHEL:NYSE',NULL,'Shell (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('UL','UL','UL:NYSE',NULL,'Unilever (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('BABA','BABA','BABA:NYSE',NULL,'Alibaba (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('TSM','TSM','TSM:NYSE',NULL,'TSMC (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('SONY','SONY','SONY:NYSE',NULL,'Sony (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('HSBC','HSBC','HSBC:NYSE',NULL,'HSBC (ADR)','stock','NYSE',40.706900,-74.011300,2),
  ('bitcoin','BTC-USD','BTC-USD','BTCUSDT','Bitcoin','crypto','crypto',0,0,1),
  ('ethereum','ETH-USD','ETH-USD','ETHUSDT','Ethereum','crypto','crypto',0,0,1),
  ('tether','USDT-USD','USDT-USD',NULL,'Tether','crypto','crypto',0,0,2),
  ('binancecoin','BNB-USD','BNB-USD','BNBUSDT','BNB','crypto','crypto',0,0,1),
  ('solana','SOL-USD','SOL-USD','SOLUSDT','Solana','crypto','crypto',0,0,1),
  ('ripple','XRP-USD','XRP-USD','XRPUSDT','XRP','crypto','crypto',0,0,1),
  ('usd-coin','USDC-USD','USDC-USD',NULL,'USD Coin','crypto','crypto',0,0,2),
  ('dogecoin','DOGE-USD','DOGE-USD','DOGEUSDT','Dogecoin','crypto','crypto',0,0,1),
  ('cardano','ADA-USD','ADA-USD','ADAUSDT','Cardano','crypto','crypto',0,0,1),
  ('tron','TRX-USD','TRX-USD','TRXUSDT','TRON','crypto','crypto',0,0,2),
  ('avalanche-2','AVAX-USD','AVAX-USD','AVAXUSDT','Avalanche','crypto','crypto',0,0,1),
  ('shiba-inu','SHIB-USD','SHIB-USD','SHIBUSDT','Shiba Inu','crypto','crypto',0,0,2),
  ('chainlink','LINK-USD','LINK-USD','LINKUSDT','Chainlink','crypto','crypto',0,0,1),
  ('polkadot','DOT-USD','DOT-USD','DOTUSDT','Polkadot','crypto','crypto',0,0,2),
  ('bitcoin-cash','BCH-USD','BCH-USD','BCHUSDT','Bitcoin Cash','crypto','crypto',0,0,2),
  ('near','NEAR-USD','NEAR-USD','NEARUSDT','NEAR','crypto','crypto',0,0,2),
  ('litecoin','LTC-USD','LTC-USD','LTCUSDT','Litecoin','crypto','crypto',0,0,2),
  ('uniswap','UNI-USD','UNI-USD','UNIUSDT','Uniswap','crypto','crypto',0,0,2),
  ('internet-computer','ICP-USD','ICP-USD','ICPUSDT','Internet Computer','crypto','crypto',0,0,2),
  ('aptos','APT-USD','APT-USD','APTUSDT','Aptos','crypto','crypto',0,0,2),
  ('stellar','XLM-USD','XLM-USD','XLMUSDT','Stellar','crypto','crypto',0,0,2),
  ('monero','XMR-USD','XMR-USD',NULL,'Monero','crypto','crypto',0,0,2),
  ('ethereum-classic','ETC-USD','ETC-USD','ETCUSDT','Ethereum Classic','crypto','crypto',0,0,2),
  ('hedera-hashgraph','HBAR-USD','HBAR-USD','HBARUSDT','Hedera','crypto','crypto',0,0,2),
  ('filecoin','FIL-USD','FIL-USD','FILUSDT','Filecoin','crypto','crypto',0,0,2),
  ('cosmos','ATOM-USD','ATOM-USD','ATOMUSDT','Cosmos','crypto','crypto',0,0,2),
  ('arbitrum','ARB-USD','ARB-USD','ARBUSDT','Arbitrum','crypto','crypto',0,0,2),
  ('render-token','RENDER-USD','RENDER-USD','RENDERUSDT','Render','crypto','crypto',0,0,2),
  ('sui','SUI-USD','SUI-USD','SUIUSDT','Sui','crypto','crypto',0,0,2),
  ('optimism','OP-USD','OP-USD','OPUSDT','Optimism','crypto','crypto',0,0,2)
ON CONFLICT ("symbol") DO NOTHING;
--> statement-breakpoint
UPDATE "instruments" SET "exchange_lat" = 0, "exchange_lon" = -157.5 + 45 * (abs(hashtext("symbol")) % 8) WHERE "kind" = 'crypto' AND "exchange_lon" = 0;
