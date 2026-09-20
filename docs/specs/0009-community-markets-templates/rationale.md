# 0009. Community markets from templates, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The product is a world map full of markets, and the crowd should be able to add their own, not just the AI factory (spec 0008). But a person typing a free market is exactly how you get unresolvable or malformed markets, which breaks the pure data resolution the whole system rests on. So the problem is: how does a human create a market that is guaranteed resolvable, without a human reviewer in the loop.

Forces:
- **Pure data resolvability.** A user created market must resolve from a free feed as deterministically as an AI one (specs 0006, 0007). The user must not be able to bind to something we cannot settle.
- **No human bottleneck.** The engineer chose automatic publishing, like the AI factory: a curated, feed bound market is safe to auto publish, so a per market approval queue would only throttle supply.
- **Safety without a reviewer.** With no human gate, safety has to come from the shape of what the user can build (a curated template) plus the same deterministic gate the AI factory uses.
- **Reuse.** The validation, probe, undecidedness, dedup, vault gate and disciplined publish already exist in spec 0008; resolution in 0006 and 0007; `open_market`, the vault and the faucet style rate limit in 0004. And the data itself already exists in the cloned repos. This feature should wire those together, not reinvent anything.
- **Creator incentive.** Human markets carry a creator share (spec 0011), unlike AI markets, so people have a reason to create.

A key fact settled the data question: everything needed is already in the cloned repos. WorldMonitor alone covers nearly the whole palette (see the evidence below), Osiris adds the maritime chokepoint counter and GDELT events, and both already express markets as "value crosses threshold X by date Y" bet templates. So this spec is about creation and resolution mechanics, not about sourcing data.

## Options considered

### Option 1: team curated, feed bound templates the user fills in, reusing the spec 0008 pipeline

Admins curate a broad catalog of resolvable templates bound to real feeds; the user fills only safe params; the same spec 0008 gate validates and auto publishes; the market carries a creator share.

**Pros**:
- A user cannot build an unresolvable or malformed market, so auto publishing stays safe.
- Reuses the whole spec 0008 pipeline and the specs 0006/0007 resolution, so almost no new settlement code.
- Broad coverage from day one because the data and even the template pattern already exist in the repos.

**Cons**:
- The breadth depends on porting many repo adapters into the engine, and user supplied question text still needs a content check.

### Option 2: free form user bindings

Let users define their own feed, metric and win conditions directly.

**Pros**:
- Maximum freedom and market variety.

**Cons**:
- Users would produce unresolvable, mis scaled or abusive bindings, which breaks pure data resolution and forces heavy moderation; the engineer explicitly chose curated templates.

### Option 3: an admin approval queue for every user market

Every user market waits for an admin before it goes live.

**Pros**:
- Maximum control over what publishes.

**Cons**:
- A human bottleneck that does not scale, and it adds no real safety over a deterministic resolvability check for a template bound market; the engineer chose automatic publishing with the admin as an after the fact brake.

### Option 4: no community markets, only the AI factory

Rely solely on spec 0008 for supply.

**Pros**:
- Less to build.

**Cons**:
- No crowd contribution and no creator incentive, which the product wants; the AI factory and community markets are complementary supply.

## Rationale

Option 1 is the design because it makes human market creation safe the same way spec 0008 made AI creation safe: the user can only produce a market from a curated, feed bound template, and every result runs the same deterministic gate (partition validator, spec 0006 probe, undecidedness, dedup) before it auto publishes. Curation answers the safety force without a reviewer; reuse answers the "wire it together, do not reinvent" force, since resolution, the vault, the publish discipline and the rate limit pattern already exist; and the creator share answers the incentive force, cleanly distinguished from AI markets by `is_ai = false` plus a `creator_user_id`. Option 2 is rejected because free form bindings break pure data resolvability, Option 3 because a per market human gate does not scale and adds nothing over the deterministic gate for a template bound market, and Option 4 because it drops the crowd and the creator incentive the product wants. Reusing WorldMonitor's own `operator`/`baselineValue`/`deadline`/`window` bet template pattern, mapped onto the spec 0002 comparators and the spec 0007 partition form, means a filled template is always partitioned and resolvable.

Three refinements make automatic publishing genuinely safe rather than only apparently so. First, a template's win condition is an aggregation plus a comparator over the resolution window, not a temporal "crosses ever", because spec 0006 resolves an anchored value or a frozen window snapshot, not a live crossing; v1 uses `latest` for prices ("value at the date") and `count` for events, both reproducible, and a design table maps each to the spec 0002 buckets and the fixed point scale. Second, carrying a creator is an honest program change, not a pure reuse: `open_market` gains a creator parameter and the engine maps the Privy DID to a wallet pubkey and initializes the `Creator` PDA, because the AI publish path deliberately opens with no creator. Third, because the user picks the threshold, a genuine uncertainty check beyond the AI factory's undecidedness gate rejects near certain count and event markets, and creator share farming (self trading) is handed to spec 0011 to exclude; per user rate limiting is not Sybil proof, so the shared vault cap with per source floors is the real supply brake. Finally, the engineer's decision to include license unclear and scraped sources explicitly overrides spec 0006's ACLED and UCDP restriction: reproducibility, not license, is the settlement criterion for now, with spec 0007 void and refund as the backstop.

## Evidence: the data palette already in the cloned repos

From the repo scans (files only, cross checked against WorldMonitor's `shared/source-attribution-manifest.json` and Osiris's `src/app/docs/apiCatalog.ts`). This is the inventory templates bind to; each needs its adapter ported into the spec 0006 framework.

| Category | Source(s) already in the repos | Resolves as | Repo location |
|---|---|---|---|
| Crypto price | CoinGecko, Binance, DIA (median), CoinPaprika | numeric threshold | spec 0006 + worldmonitor `scripts/seed-crypto-quotes.mjs` |
| Energy price | EIA (WTI/Brent, stocks), ENTSO-E (EU power), GIE (gas storage), JODI, Yahoo energy board | numeric threshold | worldmonitor `scripts/seed-eia-petroleum.mjs`, `seed-electricity-prices.mjs`, `seed-commodity-quotes.mjs` |
| Commodity / metals / ag | Alpha Vantage, Yahoo (gold/silver/copper/wheat/corn), FAO Food Price Index, CFTC COT | numeric threshold | worldmonitor `scripts/_shared-av.mjs`, `seed-commodity-quotes.mjs`, `seed-fao-food-price-index.mjs` |
| FX / indices | Yahoo Finance | numeric threshold | osiris `src/app/api/markets/route.ts`; worldmonitor `seed-commodity-quotes.mjs` |
| Maritime chokepoint transit | in house AIS chokepoint counter (aisstream.io), IMF PortWatch daily transits, WTO Hormuz tracker | numeric ship/transit count over/under | osiris `src/app/api/maritime/route.ts`; worldmonitor `scripts/ais-relay.cjs`, `seed-portwatch.mjs`, `seed-hormuz.mjs` |
| Conflict / attacks / blockades | GDELT 2.0 events (CAMEO + Goldstein), ACLED, UCDP, HDX HAPI, PortWatch disruptions | event count over/under (frozen snapshot) | osiris `src/lib/gdeltEvents.ts`; worldmonitor `scripts/seed-unrest-events.mjs`, `_conflict-gdelt-bulk.mjs`, `seed-portwatch-disruptions.mjs` |
| Weather / climate | Open-Meteo, NWS/GDACS alerts, NASA EONET | numeric threshold or event | worldmonitor `scripts/_open-meteo-archive.mjs`, `seed-natural-events.mjs`; gods-eye-view weather provider |
| Seismic | USGS | magnitude/count in a region | worldmonitor `scripts/seed-earthquakes.mjs`; gods-eye-view earthquakes layer |
| Fires | NASA FIRMS | detections in a region | worldmonitor `scripts/wildfire/firms-area.mjs` |
| Flights | adsb.lol, airplanes.live, adsb.fi | counts / presence | worldmonitor `scripts/seed-military-flights.mjs`; gods-eye-view aircraft providers |
| Macro | IMF SDMX, World Bank, FRED, ECB, BIS, Eurostat | numeric threshold | worldmonitor `scripts/_fred-seeder.mjs`, `seed-wb-indicators.mjs`, `_seed-utils.mjs` |

Prior art directly reusable, also already in WorldMonitor: the "crosses threshold X by date Y" bet template pattern (`scripts/_bet-templates-energy.mjs`, `_bet-templates-commodities.mjs`) is the shape this spec adopts; and a live Polymarket and Kalshi ingest plus a settlement checking pattern (`scripts/seed-prediction-markets.mjs`, `_forecast-market-settlements.mjs`) exist as prior art (not a resolution source for v1; we resolve from the bound feed, not another venue). Per the engineer's decision, license unclear and scraped sources are included; reproducibility, not license, is the settlement criterion, with the spec 0007 void and refund as the backstop.

## References

**Project sources** (verifiable):
- Your local `worldmonitor`, `osiris`, `gods-eye-view` (cloned, see [[local-reference-repos]] in memory): the full feed palette above, WorldMonitor's bet template pattern, and its Polymarket/Kalshi ingest.
- [spec 0002](../0002-data-model/index.md): `market_drafts`, `is_ai`, `creator_user_id`, the outcome and binding model.
- [spec 0004](../0004-core-betting-loop/index.md): `open_market`, the shared liquidity vault, seed reserves, and the faucet Postgres rate limit pattern reused for anti spam.
- [spec 0006](../0006-data-feeds-pull-oracle/index.md): the feed adapter framework and the on demand resolution read path.
- [spec 0007](../0007-resolution-refunds-failure-safety/index.md): the win condition partition validator, resolvability, and void and refund.
- [spec 0008](../0008-llm-market-factory/index.md): the validation, probe, undecidedness, dedup, vault gate and disciplined auto publish pipeline this feature reuses.

**Practices and standards**:
- Curated templates over free form input for safety, so a user cannot build an unresolvable market.
- Guided, server enforced input validation (the client never decides settlement params).
- Reuse over reinvention: one creation and resolution pipeline shared by AI and human markets.
- Our own rate limiting (a Postgres advisory lock), consistent with the faucet, no third party limiter.
