# 0017 rationale: event markets and optimistic resolution

## Context

The platform's markets resolve only from numeric feeds (prices, quakes, fires, flights), created from templates or by an AI factory that authors but never resolves (specs 0006 to 0009). The engineer wants markets people actually bet on: how often Trump posts or says a word, executive orders, votes, polls, sports, releases, and free form questions, created both by the AI and by users, with politics and fast resolving events first. Many of these have no single numeric feed; some sources are unofficial mirrors, transcripts or web pages that can be wrong, late, or change.

Hard constraints: free sources only (no paid oracle), the pure data preference where it can hold, no market left hanging (spec 0007), devnet first. The engineer also asked for live proof of every source before any design ("test it yourself first"), which the research of 2026-09-23 and 2026-09-24 provided.

## Options considered

### Option 1: Data resolution only (extend the pull oracle)
Every new kind gets an adapter and resolves automatically at `resolve_at`, like prices.
**Pros**: no new instructions; fully automatic.
**Cons**: brittle single sources (a mirror, a page layout) settle money with no way to correct them; free form questions are impossible.

### Option 2: Off chain optimistic resolution
Proposals and disputes live in the database; bonds go to the treasury and the engine repays them; the engine signs today's attestation at the end.
**Pros**: no program change.
**Cons**: the bonds are custodial; users must trust the engine for the dispute money path.

### Option 3: On chain optimistic resolution with admin arbitration (chosen)
Proposals, disputes and bonds are program accounts with escrow; the engine proposes and cranks; the admin decides disputes; expiry and grace void automatically.
**Pros**: trustless money path; wrong results can be corrected before payout; nothing hangs.
**Cons**: program work; the admin is a single arbiter on devnet.

### Option 4: Decentralized arbitration now (token vote or an external optimistic oracle)
**Pros**: no single arbiter.
**Cons**: needs a voter base or an external oracle and its token, which conflicts with building our own free stack at this stage; kept as a later step.

## Rationale

Option 3 keeps the pure data rule where it holds (data kinds are counted by code) and adds a correction window where sources are fragile, which Option 1 cannot. Bonds in escrow keep the money path trustless, which Option 2 cannot. Admin arbitration is the smallest working authority for devnet, and the engineer asked for it.

The engineer then narrowed the design:
- Only our agent proposes, and users contribute links and disputes.
- Only position holders dispute.
- The keeper key bonds from the treasury on devnet, revisited before mainnet.

The live research decided the evidence stack:
- SearXNG served real Google results.
- Two independent transcripts matched word for word under code counting, while a model miscounted.
- YouTube captions load without a key through the InnerTube method from the engineer's Search-Video project.
- Congress.gov carries Senate results in its bill actions.
- Three flight sources agree within 1 % at the median.

## Evidence (live research, 2026-09-23 and 2026-09-24)

- **Search**: SearXNG in Docker answered 25 of 25 Google queries at about one per 2.4 s. Brave returned 18 to 26 results, Bing 10. DuckDuckGo, Qwant and the Google News engine answered with a CAPTCHA. With `time_range=day`, Google returned fresh Truth Social post URLs.
- **Parallel.ai**: the free tier is a $5 monthly credit. Its Task API counted the executive orders correctly (8, the Federal Register count), but miscounted "peace" (8 instead of 10). Extract returned some pages only partly.
- **Transcripts** (UN speech 2026-09-22):
  - Factbase, singjupost and the RSBN YouTube captions agreed on 10 words.
  - FOX 5 differed on one word. NBC and ABC uploads were inflated by anchor talk.
  - A search for 2026 returned the 2025 speech on UCSB and Rev, which is why evidence dates are validated.
  - Official GovInfo transcripts appear 5 to 6 weeks after the event.
- **Politics sources**:
  - The Truth Social mirror feed holds 100 posts, about 7 days.
  - The Federal Register and whitehouse.gov feeds work, as do House Clerk XML and Congress.gov (key limit 20,000 per hour; Senate record votes are in bill actions).
  - Every public Bundestag DIP demo key answers 401. abgeordnetenwatch and dawum work.
- **Other sources**: OpenLigaDB, MLB, NHL, ESPN's alternate host, BLS v1, NHC, SWPC, Wikimedia, GitHub, Polymarket Gamma and UCDP (token, monthly release) all work. The FRED CSV only works with curl's default user agent, so the FRED key is used instead.
- **Flights**: adsb.lol counted 240 to 242, adsb.fi 239 to 241, OpenSky 224 to 225, with the median stable within 1 %. airplanes.live now answers 403.
- **Market structure**: the vault is replaced by spec 0018. Polymarket's own docs show a 2 hour challenge window and trading until resolution, which works there only because traders face each other in an order book.

## Cross check (2026-09-24)

An independent Opus pass found 19 issues across 0017 and 0018. All were verified, and the engineer decided each one: A to C as product decisions, the technical fixes one by one. For 0017:
- **Void timing (blocker)**:
  - `force_void` at 72 hours could void a market in the middle of a dispute and strand both bonds.
  - The executive order No hold equalled the grace, so those markets would void just as they became decidable.
  - Fix: void guard while a proposal is live, the grace counted from each kind's hold end, and a startup timeout check.
- **Early halt versus admin hold**: two kinds of halt, and the new `rejected` decision for premature early proposals.
- **Halt timing gaps**:
  - polls now halt at publication;
  - `by_date` markets close at their window end;
  - scheduled markets close 5 minutes before the start and halt when the start moves earlier;
  - Truth Social polling speeds up near a threshold;
  - cancellations halt.
- **Transcripts**: a single source fallback, and a stability check against later corrections.
- **Proposal security**: proposals need the oracle co signature like direct resolves, and only the admin reopens trading.
- **Dispute griefing** (engineer's decision C): at least 1 tUSDC at stake to dispute, a bond of 10 tUSDC or 1 % of the pot (whichever is higher), and console alarms at 24 and 48 hours.
- **User markets** (engineer's decision B): the normal start share stays, and the AI approves or rejects every user market with a reason, including a check that the outcome is not already decided.
- **Hints and attention**:
  - a hint alone cannot trigger an early free form result without independent corroboration;
  - `attention` markets use "first observed", so an early yes cannot flip.
- **Values that had no source**: the median of two flight sources, the bundle hash bytes, poll cadences within limits, the free form hold, and the daily agent budget.

## References

**Project sources**:
- Specs 0006, 0007, 0008, 0009, 0015, 0016, 0018; `AGENTS.md` (free sources, Clean Architecture, Tracer Bullet).
- The engineer's Search-Video project, `lib/services/youtube.ts` (InnerTube caption method).
- Installed skills `searxng-search`, `parallel-web-search`, `parallel-web-extract`, `youtube-transcript`; the `congressgov` MCP server.

**Practices & standards**:
- Optimistic oracle design (propose, challenge window, bonded dispute, arbitration).
- Deterministic settlement code over model judgment; frozen, hashed evidence.
- SSRF protection for server side fetching of user supplied links.

**Links** (verified in this session):
- [Polymarket: Resolution](https://docs.polymarket.com/concepts/resolution)
- [UMA optimistic oracle](https://docs.uma.xyz/protocol-overview/how-does-umas-oracle-work)
- [Federal Register API](https://www.federalregister.gov/developers/documentation/api/v1)
- [Congress.gov API](https://github.com/LibraryOfCongress/api.congress.gov)
- [api.data.gov developer manual](https://api.data.gov/docs/developer-manual/)
- [Roll Call Factbase transcript, UN speech 2026-09-22](https://rollcall.com/factbase/trump/transcript/donald-trump-speech-81st-united-nations-general-assembly-september-22-2026/)
- [Truth Social mirror feed](https://www.trumpstruth.org/feed)
- [whitehouse.gov news feed](https://www.whitehouse.gov/news/feed/)
- [House Clerk roll call votes 2026](https://clerk.house.gov/evs/2026/index.asp)
- [dawum API](https://api.dawum.de/newest_surveys.json)
- [OpenLigaDB](https://api.openligadb.de)
- [BLS API v2 signature](https://www.bls.gov/developers/api_signature_v2.htm)
- [NHC current storms](https://www.nhc.noaa.gov/CurrentStorms.json)
- [SWPC JSON products](https://services.swpc.noaa.gov/json/)
- [Wikimedia API rate limits](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits)
- [GitHub REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
- [Polymarket rate limits](https://docs.polymarket.com/quickstart/introduction/rate-limits)
- [adsb.fi open data](https://github.com/adsbfi/opendata/blob/main/README.md)
- [OpenSky REST API](https://openskynetwork.github.io/opensky-api/rest.html)
- [UCDP API documentation](https://ucdp.uu.se/apidocs/)
- [SearXNG search API](https://docs.searxng.org/dev/search_api.html)
- [Parallel pricing](https://parallel.ai/pricing)
- [OpenRouter models](https://openrouter.ai/api/v1/models)
- [Congress.gov MCP server](https://github.com/cyanheads/congressgov-mcp-server)
