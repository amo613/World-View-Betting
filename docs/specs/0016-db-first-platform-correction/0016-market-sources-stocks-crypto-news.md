# 0016 child: market sources, stocks, crypto and news

## Summary

Stocks and crypto become first class sources: the engine keeps a curated list of about sixty stocks and thirty crypto assets, fetches prices on a tiered cadence that stays inside every source's free limit (stocks from Finnhub with the project's key, Yahoo Finance keyless, and the Google Finance quote page which embeds the price server side; crypto from CoinGecko, Binance and Yahoo), stores an observed price with a count of agreeing sources, pins each instrument to its exchange on the map, and lets a market be created and resolved on a price with a quorum of two. News gets two new channels: Google News RSS per country on a tiered schedule for every country, and webz.io News API Lite (the project's key, 1,000 requests a month) for the twenty most unstable countries by our own index, under a hard budget the engine enforces and reconciles from the API's own remaining count. No user action ever triggers an external request. Extends spec 0006. Owns umbrella AC-16, AC-17.

## Requirements

- **AC-16**, **AC-17** as written in the umbrella `index.md`.
- **AC-16a**: a stored quote is always a price one source actually reported (never an average); `sources_agreeing` counts the sources whose latest sample is inside a five minute window and within 0.5 percent of the stored price (`abs(p - stored) / stored <= 0.005`); a market resolution requires at least two agreeing sources at `resolve_at` (spec 0006 AC-4 median and quorum, applied to quotes).
- **AC-16b**: cadence per tier: Finnhub every 60 seconds for the thirty most traded stocks and every 180 seconds for the rest (at most 60 calls a minute in total); Yahoo every 300 seconds per instrument, one call every two seconds, one warm cookie and crumb per process; Google Finance every 600 seconds per instrument, one page every ten seconds; crypto: CoinGecko every 60 seconds in one bulk call, Binance every 60 seconds in one bulk call, Yahoo every 300 seconds.
- **AC-17a**: the monthly webz.io usage never exceeds 950 (a 5 percent reserve under the 1,000 plan); the counter lives in `api_budgets`, is incremented in the same transaction as the stored articles, and after every call is set to `cap - requestsLeft` when the response carries `requestsLeft`, so drift cannot compound.
- **AC-17b**: Google News RSS runs in tiers by instability rank (top twenty every fifteen minutes, next eighty hourly, the rest every six hours; about 2,500 requests a day), one request at a time, exponential backoff on 429 and 503 recorded in `feed_jobs.last_error`; a failing country never blocks the others.

## Feature design

**Instruments** (seeded by migration `0004b`, editable by the admin console later): about sixty stocks (the largest US, EU and Asian listings: the Magnificent Seven, the S&P 500 top weights, major banks, energy, pharma, plus a dozen European and Asian blue chips) and thirty crypto assets by market cap. Columns: `symbol` unique (Finnhub form for stocks, CoinGecko id for crypto), `yahoo_symbol` (`NVDA`, `BTC-USD`), `google_symbol` (`NVDA:NASDAQ`, `BTC-USD`), `binance_symbol` null for stocks (`BTCUSDT`), `name`, `kind`, `exchange`, `exchange_lat`, `exchange_lon`, `tier` (1 for the thirty most traded stocks), `active`. Stocks pin to their exchange's coordinates; crypto pins to one of eight fixed ring coordinates (equal longitudes at latitude 0, committed in the seed) chosen by `hash(symbol) % 8`.

**Quote fetch** (engine jobs per source and tier, each one request at a time):
1. Finnhub `/quote?symbol=` for stocks (`c` price, `pc` previous close); the anchor for stocks.
2. Yahoo `/v8/finance/chart/{yahoo_symbol}?range=1d&interval=1d` with the cookie and crumb flow; backoff on 429.
3. Google Finance `https://www.google.com/finance/quote/{google_symbol}`: fetch with a browser user agent, parse the first `$<number>` inside the price span that follows the company name block (the page embeds it server side; the parser is a small function with a saved page fixture; the empty result rule marks the job failed when it parses nothing twice in a row).
4. Crypto: CoinGecko `/simple/price` bulk (the anchor; the adapter exists), Binance `/api/v3/ticker/price` bulk, Yahoo per instrument.
5. Price selection at write time over the sources with a sample inside the five minute window: three or more → the middle value; two → the anchor's value if present, else the lower of the two; one → that value. `sources_agreeing` per AC-16a. Store `price numeric(20,8)` unrounded, `source` = the source whose value was stored, `prev_close` from the anchor, else Yahoo. A `quotes` row is written whenever any source answers.

**Map layer** `quotes` (registry entry: `point`, zoom `[0, 20]`, `pointCap: 200`, `defaultOn: false`, the finance token color, no `linkRadiusM`; market linking is by `instrument_id`): one point per instrument at its pin, card shows price, change since previous close, sources agreeing, a 24 hour sparkline from `quotes`, and "Create a market on NVDA". Pins at one exchange cluster into a stacked list card.

**Markets on quotes**: template kind `price` with comparator (`>=` or `<=`) and threshold; the oracle binding source is `quotes` with `instrument_id` (`markets.instrument_id` nullable column, added in `0004b`); at `resolve_at` the engine fetches the sources on demand (spec 0006 AC-4), requires two agreeing, and signs the attestation; with one source it holds and retries on the spec 0007 ladder. The prefill template titles "Will NVDA close above $250 by …?".

**Google News per country** (engine job, tiered by `country_instability.score` rank): `https://news.google.com/rss/search?q=<country name>&hl=en-US&gl=US&ceid=US:en`, parsed like the existing RSS adapter, `country` set from the query through the country key module, `source = google_news`, `url` unique dedupe; concurrency one; backoff on 429 and 503.

**webz.io Lite** (engine job, daily at 04:00 UTC):
- Select the top twenty countries by `country_instability.score`.
- Query, pinned: `GET https://api.webz.io/newsApiLite?token=$NEWS_LITE_API_KEY&q=thread.country:<ISO2> language:english&sort=relevancy&size=10`; page two for the top ten through the returned `next` token verbatim. That is 30 requests a day, about 900 a month.
- Field map: `post.title → headline`, `post.url → url`, `post.published → published_at`, `post.sentiment → sentiment_label`, `thread.site → site` (stored in `raw` and shown on the card), `thread.country → country`, `source = webz`; a fixture test against a saved response body.
- Budget: before each request the job reads `api_budgets` for `(webz, current month)`; at or above the cap it skips and logs; the request, the stored posts and the counter update commit in one transaction; after the call `used = cap - requestsLeft` when present, else `used + 1`.
- Batching several countries in one boolean query is not used for the daily job (ten posts split unevenly across countries, measured 3 versus 7); the code keeps a batched mode for a future catch up run.

**`news_items` changes** (`0004b`): `sentiment_label` text check in (`positive`, `neutral`, `negative`); `sentiment` numeric stays for a score; `source` holds the provider (`feeds` rows `google_news` and `webz` seeded with `needs_key`, `commercial_ok`, `adapter_status = live`); index `(country, published_at desc)`.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/map/quotes` | GET | `bbox` | instrument points with the latest quote | public | 400 |
| `/api/quotes/[symbol]` | GET | symbol, `range?` | quote history from `quotes` | public | 404 |
| `/api/news` | GET | `country`, `source?` | `news_items` rows (webz first) | public | 400 |
| `/api/markets` | GET | `instrumentId?` | markets on that instrument | public | 400 |
| `/api/admin/instruments` | GET, POST | list, toggle active, set tier | rows | admin | 403 |

**Value sourcing**:
| Action | Value | Source |
|---|---|---|
| Price shown | the stored observed price | `quotes.price` |
| Change | `price / prev_close - 1` | `quotes.prev_close` |
| Trust | sources agreeing | `quotes.sources_agreeing` |
| Market resolution | observed price at `resolve_at` | on demand fetch of the sources by the engine, quorum two (spec 0006 AC-4) |
| Country news | rows | `news_items` by `country`, `source` |
| Sentiment | label | `news_items.sentiment_label` (webz rows only; RSS rows show none) |
| Budget left | `cap - used` | `api_budgets` |
| Which countries get webz | top twenty by score | `country_instability` at 04:00 UTC |

**Key invariants**:
- The web never calls Finnhub, Yahoo, Google, CoinGecko, Binance or webz.
- A stored quote is an observed value; a resolution never rests on one source.
- Every cadence stays under its source's free limit by construction (AC-16b).
- The webz counter and the stored posts commit together; the API's remaining count is the truth.

**Security model**: keys engine only; the admin instrument list is behind the spec 0015 admin gate.

**Configuration required**:
- `FINNHUB_API_KEY`, `NEWS_LITE_API_KEY` (present in `.env.local`), engine only.
- `WEBZ_MONTHLY_CAP` default 950.

**Critical test scenarios**:
- Parser fixtures: Finnhub JSON, Yahoo chart JSON, a saved Google Finance page, CoinGecko and Binance bulk JSON; all yield the same price to the cent; a changed Google page fails the parser and the empty result rule marks the job failed, verifies **AC-16**.
- Selection: sources 227.38, 227.40, 240.00 → stored 227.40, agreeing 2; two sources with Finnhub present → the Finnhub value; one source → that value with agreeing 1, verifies **AC-16a**.
- Cadence: a simulated minute never issues more than 60 Finnhub calls, one Yahoo call per two seconds, one Google page per ten seconds, verifies **AC-16b**.
- webz job at `used = 949` makes one request then stops; a crash between fetch and store leaves the counter unchanged; a response with `requestsLeft = 940` sets `used = 10`, verifies **AC-17a**.
- Google News tiers: rank 1 to 20 run every 15 minutes, rank 21 to 100 hourly, the rest every 6 hours; one failing country still leaves the others written, verifies **AC-17b**.
- A price market resolves with quorum two and signs; with one source it holds and retries, verifies **AC-16a**.

## Rationale (short)

Three free sources with observed price selection give a keyless, resilient quote without paying for market data; Finnhub anchors stocks because it is official and the key exists, CoinGecko anchors crypto because the adapter already exists and Finnhub's crypto endpoint is not on the free tier. Google Finance is kept because the engineer asked and the check proved the price is in the page; it is never the only source. Tiered cadences are what make the budgets close on paper before they are tested. Spending webz.io on the countries our own index ranks highest turns a small budget into sentiment where it matters, and doing it on a schedule keeps clicks instant.
