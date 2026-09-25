# 0017 child: source adapters and the flight median

## Summary

Every new market kind reads a free source through its own engine adapter: a `feeds` catalog row, a pure parser tested against saved fixtures, and a probe in the acceptance script. All endpoints below were called live on 2026-09-23 or 2026-09-24 unless marked. Flight markets move from one source to the median of three.

## Adapters

| Adapter (`feeds.source`) | Kinds | Endpoint | Key | Limit | Live status |
|---|---|---|---|---|---|
| `truthsocial_mirror` | `truth_posts` | `https://www.trumpstruth.org/feed` (RSS; `trumpstruth.org` redirects) | none | undocumented; polled every 600 s | 100 posts covering about 7 days (4 to 26 per day) |
| `factbase` | `mention_count` | `https://rollcall.com/factbase/trump/transcript/<slug>/` | none | undocumented | 200, speaker segments with time ranges |
| `youtube_captions` | `mention_count`, `attention` (views) | InnerTube player (evidence child) | none | undocumented | 4 of 4 uploads, 0.4 to 1.4 s |
| `federal_register` | `executive_orders` | `https://www.federalregister.gov/api/v1/documents.json` with the executive order type and signing date range | none | undocumented | 200; count matched (8) |
| `whitehouse_feeds` | `executive_orders`, events | `https://www.whitehouse.gov/news/feed/`, `https://www.whitehouse.gov/presidential-actions/feed/` | none | undocumented | news feed 200 with 30 items; actions feed verified by the research agent |
| `house_clerk` | `vote_result` | `https://clerk.house.gov/evs/<year>/roll<NNN>.xml` | none | undocumented | 200 |
| `congress_gov` | `vote_result` (House votes, Senate results), bills | `https://api.congress.gov/v3/house-vote/...`, `.../bill/<congress>/<type>/<number>/actions`, `.../nomination/.../actions` | `CONGRESS_GOV_API_KEY` | header shows 20,000 per hour for our key | House votes 200; bill actions carry Senate record votes ("Passed Senate ... 51 - 50. Record Vote Number: 372"); there is no senate vote endpoint (404); nomination actions confirmed by the probe |
| `abgeordnetenwatch` | `vote_result` (Bundestag) | API v2 polls and votes | none | 30 per minute (docs) | 200 |
| `bundestag_dip` | Bundestag procedures | `https://search.dip.bundestag.de/api/v1/` with `Authorization: ApiKey` | `BUNDESTAG_DIP_API_KEY` (personal, optional) | 25 parallel (docs) | every published demo key answers 401 |
| `dawum` | `poll_threshold` | `https://api.dawum.de/newest_surveys.json` | none | undocumented; ODbL attribution | 200 (INSA 2026-09-22: AfD 29.5) |
| `openligadb` | `sports_result` | `https://api.openligadb.de/getmatchdata/<league>` | none | undocumented | 200 (Bayern 7:0 Union) |
| `espn` | `sports_result` | `https://site.web.api.espn.com/apis/site/v2/sports/<sport>/<league>/scoreboard`, second host `https://cdn.espn.com/core/<league>/scoreboard?xhr=1` | none | undocumented | both 200; `site.api.espn.com` answers 403 |
| `mlb` | `sports_result` | `https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=<day>` | none | undocumented | 200 |
| `nhl` | `sports_result` | `https://api-web.nhle.com/v1/score/<day>` | none | undocumented | 307 from `score/now`, follow it |
| `jolpica` | `sports_result` (F1) | `https://api.jolpi.ca/ergast/f1/...` | none | 4 per second, 500 per hour (docs) | 200 (research agent) |
| `bls` | `econ_release` | `POST https://api.bls.gov/publicAPI/v1/timeseries/data/` | none (v2 with a free key: 500 per day) | v1: 25 per day (docs) | 200 (CPI-U Aug 2026: 334.980); the BLS website and calendar answer 403 |
| `fred` | `econ_release`, release calendar | FRED API series observations and release dates | `FRED_API_KEY` (present) | undocumented | key valid; the keyless CSV works only with a default curl user agent, so it is not used |
| `nhc` | `hazard` | `https://www.nhc.noaa.gov/CurrentStorms.json` | none | undocumented | 200 (4 active storms) |
| `swpc` | `hazard` | `https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json` | none | undocumented | 200 |
| `wikimedia_pageviews` | `attention` | `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/<project>/all-access/user/<article>/daily/<start>/<end>` | none, descriptive user agent required | see Wikimedia docs | 200; a day is complete the next day |
| `github` | `attention` | `https://api.github.com/repos/<owner>/<repo>` (`stargazers_count`) | none | 60 per hour without a token (header) | 200 |
| `ucdp` | monthly conflict event count markets (the conflict template family of spec 0009, as an authoritative monthly source beside GDELT), country instability index input (spec 0006 AC-10) | `https://ucdpapi.pcr.uu.se/api/gedevents/<version>` with header `x-ucdp-access-token`; the monthly candidate release (26.0.8 on 2026-09-24) for recent months, the yearly GED (26.1) for history | `UCDP_API_KEY` (present, optional) | 5,000 requests per day, every page and every error counts, reset at midnight UTC (UCDP's own message) | 200; 26.0.8 holds 1,774 events since 2026-08-01 and none for September yet (a month arrives with the next monthly release); each versioned URL returns the same data forever, so it is a frozen, reproducible snapshot |
| `polymarket_gamma` | topics only | `https://gamma-api.polymarket.com/events?active=true&closed=false&order=volume24hr&ascending=false&limit=<n>` | none | 4,000 per 10 s (docs) | 200 |
| `kalshi` | topics only | public events API | none | tiered (docs) | 200 |
| `adsb_fi` | `flights` | `https://opendata.adsb.fi/api/v2/lat/<lat>/lon/<lon>/dist/<nm>` (aircraft under `aircraft`, not `ac`) | none | 1 per second; non commercial terms (docs) | 200 |
| `opensky` | `flights` | `https://opensky-network.org/api/states/all?lamin=&lomin=&lamax=&lomax=` | none (anonymous) | 400 credits per day, 1 credit up to 25 square degrees (header and docs); commercial use needs a license | 200 |
| `adsb_lol` | `flights` (existing) | existing adapter | none | throttles by IP (existing gate) | 200 |

Parsers are pure functions over saved fixtures. The Truth Social parser tells reposts and replies apart from the item content, and the probe compares that against the status page. Economic adapters store the release day value as the first release.

## UCDP as a display feed (engineer's request, 2026-09-24)

UCDP data is shown like every other source, not only used for settlement. It joins the existing views, with no new layer, toggle or label, and follows the spec 0016 ingest pattern (the engine writes rows, the web reads rows).

- **Conflict layer**:
  - A second job `conflict_ucdp` (`layers/ucdp.rs`, `source` `ucdp`) writes points into the existing `conflict` layer.
  - The conflict layer applies each source's own window: GDELT stays at 7 days, UCDP gets 90 days, because its monthly releases are about a month old when they arrive. UCDP rows are kept 400 days, for briefs and the index.
  - The job checks once a day for a new monthly candidate release.
- **Point**: `key` = UCDP `id`, `name` = `conflict_name`, `lat`/`lon`, `observed_at` = `date_end`. The `country` (ISO2) comes from the Gleditsch and Ward code (`gwnoa`) through a static table.
- **Card**: the existing conflict card shows these fields when the point comes from UCDP; the source line names UCDP like any other card's source line.
  - the violence type (state based, non state, one sided), `side_a` against `side_b`, and the dyad;
  - deaths best (low to high) with civilians;
  - place (`where_description`, `adm_1`, `adm_2`) with its precision, and the dates with their precision;
  - the source headline, office and date, and the number of sources.
- **Marker**: the existing conflict marker, sized by deaths on a log scale.
- **Country brief**: the existing conflict block gains the UCDP figures, without a label of its own:
  - events and deaths of the last 90 days by violence type, and the trend against the 90 days before;
  - the top 3 conflicts by deaths;
  - the 5 latest events (date, place, deaths, sides, source headline).
- **Instability index**: per country UCDP deaths of the last 90 days become an input of the conflict component (versioned config, display only, spec 0006 AC-10). GDELT stays the live signal.
- **Ingestion**:
  - The job reads the newest monthly candidate version and fetches its months (page size 1,000). Rows are keyed by month, and a newer release, monthly or quarterly, replaces the rows of the months it covers.
  - A one time backfill loads 2026 from the candidate releases and 2025 from the yearly GED (26.1).
  - A run needs at most about 50 requests, far under the 5,000 per day.

## Poll cadences

Every adapter polls only while a market needs it, and stays inside its limit:

| Adapter | Cadence |
|---|---|
| `truthsocial_mirror` | 600 s; 60 s once a market's count is within 2 of its threshold |
| `whitehouse_feeds` | 10 min |
| `federal_register` | hourly (confirmation) |
| `house_clerk`, `congress_gov` | 15 min on session days |
| `abgeordnetenwatch` | 30 min |
| `dawum` | 10 min, so a poll halts trading within minutes of publication |
| Sports adapters | 15 min before an event, 5 min while it runs |
| `bls` | only around a scheduled release (v1 allows 25 calls per day) |
| `fred` | at the release |
| `nhc`, `swpc` | 15 min |
| `wikimedia_pageviews` | daily |
| `github` | at most every 10 min per repository, rotating when more repositories are open (60 per hour without a token) |
| YouTube views | 30 min |
| `ucdp` | monthly, at the candidate release |
| `polymarket_gamma`, `kalshi` | hourly |
| Flights | only at resolution (the map layer has its own budget) |

## Flight median

At resolution the adapter queries adsb.lol, adsb.fi and OpenSky within 10 seconds of each other. It counts airborne aircraft (not on the ground, position at most 60 seconds old, inside the market's circle by haversine distance) and takes the median of the sources that answered. With exactly two answers the median is their mean, rounded down. With fewer than 2 answers the spec 0007 ladder retries.

Live comparison over three rounds, 100 nautical miles around New York:
- adsb.lol counted 240 to 242, adsb.fi 239 to 241, OpenSky 224 to 225 (about 7 % lower).
- adsb.lol and adsb.fi shared about 99 % of their aircraft.
- The median stayed within 1 %.

The map layer keeps its own adsb.lol budget through the existing gate. Resolution makes one call per source.

## Rationale (short)

The engineer asked for keyless sources where possible and for a second and third flight source. airplanes.live now answers 403 ("contact us") and was dropped. For the Senate, the engineer chose Congress.gov over a headless browser, and the live check with the engineer's key confirmed that bill actions carry Senate record votes.
