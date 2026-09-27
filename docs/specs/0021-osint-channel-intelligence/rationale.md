# 0021. OSINT channel intelligence: rationale

## Context

Spec 0019 AC-22 added an `osint` map layer: every 15 minutes the engine fetches the keyless public preview (`t.me/s/<handle>`) of 11 hard coded Telegram channels, all about the wars in Ukraine and the Middle East, and writes each post of the last day as a raw point. The judge of spec 0017 may cite matching posts as secondary evidence, never as the deciding item (basis: `apps/engine/src/sources/osint.rs`, `apps/engine/src/agent/judge.rs`, spec 0019 AC-22).

A live audit on 2026-09-27 showed what that looks like for a user. 174 posts sat on only 20 map points, because a post lands in the middle of the country it names (43 stacked on Russia, 38 on Ukraine, 38 on Palestine). One channel supplied 54 of the 174. 36 posts were Cyrillic and untranslated. Nothing said whether a post was a claim or a settled fact, nor how reliable its channel is. The layer covered war only, while the product's markets are mostly finance, crypto, politics, sports and disasters. The list lived in code, so every change needed a deploy, and the posts fed nothing but the layer and the judge's keyword search.

The forces: the project uses only free public data (no paid oracle, spec 0006); money and resolution paths must never be decided by a partisan source (spec 0017); the engine and web share one Postgres schema and keep short lived data in Redis (the engineer's standing rule after the map history filled the 5 GB volume); every public route sits behind the spec 0020 limiter; and the team is one engineer with an AI builder, so every moving part must be cheap to run and easy to reason about.

Not deciding keeps a layer that looks busy but tells a trader little, adds nothing to the ticker, the analysis or market ideas, and cannot grow beyond war channels without code changes.

## Options considered

### Option 1: Fix in place (translate and relocate raw posts)

Keep one map point per raw post and the list in code; add a per post model call for translation and a place lookup.

**Pros**:
- Smallest change; no new tables.
- Fixes the untranslated text and the country center stacks.

**Cons**:
- No grouping: ten channels about one strike stay ten points, so the stacks move but do not shrink.
- No claim or confirmation status and no trust, so nothing can safely flow into the ticker, alerts or market ideas.
- The list stays in code; no discovery; one call per post costs several times the batched price.

### Option 2: An engine OSINT feature with a managed channel list, an event store and a cheap batch analyst (chosen)

Channels move into a table managed from the admin console. The engine fetches incrementally by activity, filters bulk channels, and sends posts in micro batches of up to 30 to a cheap model that translates, rates, locates and groups them into events. Events are confirmed by two camps or an independent source, channels earn trust from their record, and confirmed events feed the ticker, analysis, market seeds, alerts, the public API and weighted evidence. A new News panel shows the feed.

**Pros**:
- Turns posts into located, grouped, rated events that the rest of the product can use safely.
- The source list grows without deploys, including by discovery through forwards.
- Micro batching keeps the cost near 0.6 USD a day at the seed list's volume.
- Stays keyless and free at the data layer, in line with spec 0006.

**Cons**:
- Four new tables, four engine jobs and a new admin tab.
- Model grouping can be wrong, and confirmation by two camps is a heuristic.
- Still depends on the preview HTML and cannot reach channels without a web preview.

### Option 3: A logged in Telegram account (MTProto)

Read channels through Telegram's client API with a phone number account: real time updates, exact views, reactions, global search, and channels whose web preview is off.

**Pros**:
- Real time delivery and richer metadata.
- Reaches channels the preview cannot (for example Reuters or CNBC, where they exist as public channels).

**Cons**:
- Needs a phone number account, API credentials and a long lived session secret; no longer keyless.
- Telegram limits automation (flood waits); an aggressive client risks the account being banned.
- A persistent connection and a new dependency in the engine, for data the preview already delivers every few minutes.
- Solves transport only; translation, grouping, trust and the flow into the product are still needed on top.

### Option 4: A third party OSINT feed

Buy or scrape an existing aggregated OSINT service instead of reading channels.

**Pros**:
- Someone else curates, groups and geolocates.

**Cons**:
- The good ones are paid or restrict reuse, against the free data rule of spec 0006.
- No control over sources, camps, trust or the confirmation rule the resolver relies on.
- Mostly war focused, so it would not cover finance, crypto, politics or tech.

## Rationale

Option 2 is the only one that turns the layer into something the rest of the product can trust. The failure the audit showed is not missing translation (Option 1) or missing transport (Option 3); it is that posts are not events and nothing separates a claim from a fact. The event store with the two camps rule gives exactly that separation, and it is what makes it safe to feed the ticker, alerts and market ideas: they only ever see confirmed events, while the map and feed show everything with its status (basis: spec 0017 never decisive alone rule; corroboration by independent sources).

The engineer asked for the feed to stand on its own and still feed the ticker, the analysis and market suggestions. Keeping OSINT events in their own tables rather than writing them into `news_items` honors that: the News tab and the headline ticker keep their meaning, and each consumer reads confirmed events through one filter. Postgres holds only what readers need (channels, events and their posts for 30 days, as evidence and for the feed), while cursors, the queue, rates and forward counts live in Redis (basis: the engineer's ephemeral data rule; `redis-patterns`).

The cheap model is the engineer's pick and a sound one: `openai/gpt-6-luna` costs 0.10 USD per million input tokens and 0.50 USD per million output tokens, has a context of about a million tokens and supports strict JSON schema output, so a call with 30 posts plus up to 400 open events fits easily and the answer can be validated. Posts go out in micro batches (a call at 30 waiting posts or after 5 minutes), which at about 1,400 posts a day means roughly 290 mostly small calls and about 0.6 USD a day (see *Cost estimate*), far under the 2 USD cap the engineer set. The batch variant at half the price answers with a delay that does not fit a 5 minute cycle. The model runs with its own `OSINT_MODEL` and budget, and the agent's `spent_today` excludes the OSINT kinds, so it can never starve the judge's `AGENT_MODEL` budget (basis: `apps/engine/src/agent/model.rs`, whose `spent_today` today sums every run).

The confirmation rule carries the whole design, so it is built to resist the obvious ways it fails (basis: corroboration by independent sources). Camps are a fixed enum, not free text, so "Russia" and "Russia official" cannot confirm each other. Only posts that assert something count as support: a Ukrainian channel reporting "Russia claims X" attributes the claim and adds no camp, and a denial attaches to the event without counting as support. Forwards never add the forwarder's camp. A news headline confirms only after the model checks, against the outlet names, that it reports the same event from an outlet independent of the event's camps, because word overlap alone matches dozens of war headlines every hour and several seeded channels are also RSS feeds. Hazard and sanctions feeds confirm only by matching type and distance; the GDELT `conflict` and FIRMS `fires` layers are excluded because they produce rows in every war zone every few minutes and would confirm almost any claim on arrival. Refutation is asymmetric on purpose: in a war both sides deny routinely, so an opposing denial only marks an event as disputed, and only a neutral or highly trusted source can contradict it and cost the carrying channels trust.

Locations come from the model naming a place and a bundled gazetteer resolving it, not from the model inventing coordinates: models misplace coordinates by kilometres, while GeoNames `cities1000` covers front line villages with no rate limit and no cost, under CC BY 4.0 with an attribution line. The online geocoder of spec 0020 is paced at one request a second and would stall at thousands of posts a day.

Trust starts from the admin's prior and learns with a weight of ten pseudo observations, so a channel needs a real record before its score moves far from the starting value, and each channel counts once per event, so a flood of posts cannot buy trust (basis: Bayesian smoothing of a success rate). MTProto stays out: it answers a transport problem the preview already covers every few minutes, at the cost of an account, a secret and ban risk.

## References

**Project sources**:
- `apps/engine/src/sources/osint.rs` (today's channels, parser and placement), `apps/engine/src/agent/judge.rs` (`gather_osint`, the `t.me` never decisive rule), `apps/engine/src/factory/breaking.rs` (topic seeds), `apps/engine/src/alerts/mod.rs` (watch area alerts), `apps/engine/src/analysis/mod.rs` (spikes by distinct publishers), `apps/engine/src/agent/model.rs` (budgeted model calls)
- Specs 0006 (free data, news clustering), 0017 (evidence and the judge), 0019 AC-22 to AC-31 (OSINT, alerts, public API, i18n), 0020 (route classes, limiter)
- AGENTS.md (Clean Architecture, folder by feature, fail fast env validation, Railway only database)
- Installed skills `drizzle-orm-patterns`, `postgres`, `redis-patterns`, `use-railway`, `karpathy-guidelines`

**Practices & standards**:
- Corroboration by independent sources before amplification
- Bayesian smoothing of a success rate (prior plus pseudo counts)
- Strict schema validation of model output; untrusted content treated as data (prompt injection defense)
- Strangler replacement behind a stable interface (the `osint` layer key)

**Links** (web verified on 2026-09-27):
- OpenRouter, GPT-6 Luna model page: https://openrouter.ai/openai/gpt-6-luna
- OpenRouter, structured outputs: https://openrouter.ai/docs/features/structured-outputs
- GeoNames export, `cities1000.zip`: https://download.geonames.org/export/dump/cities1000.zip
- GeoNames export readme (CC BY 4.0 license): https://download.geonames.org/export/dump/readme.txt
- GeoNames about: https://www.geonames.org/about.html
- Telegram client API (MTProto), the option left out: https://core.telegram.org/api
- Example keyless channel preview: https://t.me/s/financialjuice

## Evidence

### Audit of the current layer (2026-09-27)

- 174 posts in the last 24 hours on 20 distinct map points; biggest stacks 43 (RU), 38 (UA), 38 (PS).
- Posts per channel: QudsNen 54, intelslava 21, militarysummary 19, wartranslated 17, rybar 15, CIG_telegram 15, UkraineNow 14, Middle_East_Spectator 7, insiderpaper 6, idfofficial 4, DeepStateUA 2.
- Placement: 101 at the channel's home, 73 at a named country. Script: 36 Cyrillic, 138 Latin.
- All 11 previews live with fresh posts on the audit day.

### Model facts (OpenRouter models API, 2026-09-27)

| Model id | Input USD per million | Output USD per million | Context | Structured outputs |
|---|---|---|---|---|
| `openai/gpt-6-luna` | 0.10 | 0.50 | 1,050,000 | yes |
| `openai/gpt-6-luna:batch` | 0.05 | 0.25 | 1,050,000 | yes (delayed answers) |

### Channel research (2026-09-27)

Every seeded channel was fetched through `https://t.me/s/<handle>` with 1 second spacing; each had posts and a newest post no older than 2026-09-13. Rates are estimates from about 20 newest posts per page.

Measured rates of note: financialjuice about 74 a day, markettwits about 95, LastQuake2 about 117 (filtered to magnitude 5 and up), presstv about 144, iranintltv about 260, tass_agency about 96, spiegelonline about 77, AlArabiya about 70, abualiexpress about 64, QudsNen about 54.

Checked and left out:
- Stale or empty: ReutersWorldChannel (last 07-18), afp_fr (discontinued), nytimes, washingtonpost, skynews, cnnbrk, bnonews, AlJazeeraEnglish, investigations (09-12), StraitsTimes (09-01).
- No web preview (redirect): reuters, wsj, cnbc, zerohedge, firstsquawk, forexlive, lookonchain, visegrad24, axios, DW, BILD, WELT, ZDF, WHO, CDC, NWS, polymarket, kalshi; RT, Sputnik and rian_ru redirect as well, likely the EU block, which the Railway region (europe-west4) sees too.
- Bulk feeds left for the filter or our own data feeds: cveNotify (about 230 a day), EarthquakeAlertTelegram (about 670), infoBMKG (about 450), kpszsu (air raid alerts, about 295), marketfeed (about 250), ClashReport (about 138).
- Also live but not seeded (available through the admin tab): moneycontrolcom, TheFinancialExpressOnline, rbc_news, bwenews, theblockbeats, unfolded, glassnode, cryptoquant_official, whitehouse, news_kremlin, bricsnews, auf1tv, nexta_live, Disaster_News, meteo_tropicale, vxunderground, hacker_news_feed, worldnews, tagesschau (unofficial mirror), ajmubasher, disclosetv, epochtimes, farsna, Almasirah_En, tasnimnews_en, ourwarstoday, asianomics, liveuamap, markettwits, CoinDeskGlobal, the_block_crypto.

Gaps no channel fills: German public broadcasters and the federal government, WHO, CDC, ECDC, USGS, NWS, GDACS, and any quality Korea or Taiwan strait channel.

Preview markup facts used by the design: each post carries rounded view counts (`tgme_widget_message_views`, for example `82.3K`) and, when forwarded, `tgme_widget_message_forwarded_from` with a link to the original post when the source is a public channel (102 of 121 forwards in the sample were linked). The verified badge appears as `verified-icon` in the page header.

### Cost estimate

About 1,400 candidate posts a day for the seed list after filters. With micro batches (a call at 30 waiting posts or after 5 minutes) that is about 290 calls a day, mostly small. Per call about 14,000 input tokens (instructions, up to 400 compact open events, the posts) and about 250 output tokens per post (English and German fields). Daily about 4 million input tokens (0.40 USD) and 0.35 million output tokens (0.18 USD). The news verification calls (`osint_confirm`, a few hundred small calls) add a few cents, the weekly assessment of up to 20 candidates is negligible. Total about 0.6 USD a day against a 2 USD cap.

### Cross check (2026-09-27)

An independent read only review on a second model returned 34 findings; all were checked against the code and resolved in `index.md`:
- Decision gaps closed: a fixed camp enum instead of free text labels; batch local new event labels so posts of one call can share an event; validation of the model's ids, refs and countries; refuting and attributing posts never count as support (the `stance` field); forwards never add the forwarder's camp and forwards of our own channels are dropped; trust credit and its move on a flip, committed with the status change under a guard; every 24 hour event offered to the model; a defined publish job (cadence, props, one transaction, `store::job_result` so the map cache and freshness badge update); the raw fallback's placement, timing and outage handling; `posts_per_day` measured from each fetched page; one shared significant words function; a ticker time bound, mix and keyset cursor; 8 days of OSINT titles on both sides of the analysis; the factory's source list and weight; alert dedup, cursor and open markets only, with the web `AREA_LAYERS` mirror; source links in the public list; the agent budget no longer counting OSINT spend; the admin enums, resume reset, guarded pause, handle pattern and candidate reactivation; the `NewsList` source and the right side panel; every window's timestamp.
- Soundness fixes: `conflict` and `fires` layers no longer confirm; the news match is verified by the model for sameness and independence; refutation needs a neutral or highly trusted source (else disputed); country fallback uses the label point (the bounding box middle put Russia in the Norwegian Sea); the public layer read no longer leaks raw text; a crash safe queue with single flight locks; importance and location only from supporting posts; evidence shows the live event status; gazetteer alternate names and a sea list; a 7 day layer window for playback and the judge; micro batch cost and `max_tokens`; no market seeds from conflict events until war market guardrails exist.
