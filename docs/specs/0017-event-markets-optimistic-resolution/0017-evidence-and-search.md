# 0017 child: evidence, search and transcripts

## Summary

The agent finds evidence with a self hosted SearXNG (Google, Brave and Bing results for free), falls back to Parallel.ai only when SearXNG returns nothing, extracts the main text of every page in Rust, and stores a compressed copy with a hash and a detected event date. Speeches come from Roll Call Factbase (speaker segmented) and from YouTube captions fetched without a key. Counting is always code; a model only judges free form evidence.

## Search: SearXNG

- **Deployment**: the official `searxng/searxng` image as its own Railway service, reachable only over private networking. Settings: `use_default_settings: true`, `server.secret_key` from the environment, `server.limiter: false`, `server.image_proxy: false`, `search.formats: [html, json]`. Engines `google`, `brave` and `bing` stay on; `duckduckgo`, `qwant` and `google news` go off, because they answered with a CAPTCHA in the live test. Local development runs the same image in Docker.
- **Discipline**: at most one query every 2 seconds. The live test ran 25 of 25 Google queries at about one per 2.4 seconds from a home line; a data center IP may be blocked sooner. Results are cached in Redis per query for 10 minutes. `time_range=day` for fresh events: Google honors it, Bing returned nothing, Brave ignored it.
- **Fallback**: no results or an error → the Parallel Search API when `PARALLEL_API_KEY` is set → otherwise the run ends as `not_yet`.
- **Monitoring**: count `unresponsive_engines` per engine and log a warning when Google turns unresponsive.

## Parallel reserve

- Only the Search and Extract endpoints are used. Pricing: Search $1 to $5 per 1,000 calls, Extract $1 per 1,000; the free tier is a $5 monthly credit (about 5,000 of the cheapest calls); limits are 600 per minute.
- Never the Task API for counting or deciding: in the live test it miscounted "peace" in the UN speech (8 instead of 10).

## Fetch and extraction

- **Fetching**: `reqwest` with a browser like user agent, a 10 second timeout, at most 5 redirects and 5 MB. The SSRF guard refuses private, loopback and link local addresses. The HTTP status is stored, and so is the registrable domain (public suffix list), which the hint corroboration rule of the optimistic child uses.
- **Extraction**: the main text comes from a maintained Rust readability crate; the build picks between `dom_smoothie` and `readability` by testing both on the fixture pages. The text is whitespace normalized; its sha256 is `content_sha256` and its gzip is `content_gz` (at most 2 MB compressed).
- **Count on clean text only**: counts use only the extracted main text or a site parser (Factbase segments), never the whole page. In the live test, page residue inflated a count from 10 to 11.
- **Event date detection**: taken from JSON-LD `datePublished`, `article:published_time`, `time` tags, dates in the URL path, then dates in the title and text. Evidence whose detected date lies outside the market window is rejected. In the live test, a search for the 2026 speech returned the 2025 speech on UCSB and Rev.

## Transcripts

- **Factbase**: `GET https://rollcall.com/factbase/trump/transcript/<slug>/` (plain HTTP, 200 in the test).
  - Each segment is a speaker in `<h2 class="text-md inline">`, a time range such as `00:00:00-00:00:45`, and its text in the `leading-loose` div.
  - The slug is found with SearXNG ("factbase transcript <event>") and then date checked.
  - The UN speech of 2026-09-22 was online the next day.
- **YouTube captions**: a Rust port of the engineer's Search-Video `fetchTranscript` (`Search-Video/lib/services/youtube.ts`).
  - **Request:** POST `https://www.youtube.com/youtubei/v1/player?key=<public InnerTube web key>` with the iOS client context (`clientName IOS`, `clientVersion 20.10.4`, `deviceModel iPhone16,2`) and the matching iOS user agent. The Android client (`20.10.38`, SDK 34) is the fallback.
  - **Track:** prefer a manual English track over the automatic one, then `GET <baseUrl>&fmt=json3` and join the event segments into cues.
  - **Stored:** as a transcript with `speech_only = true` only for a full speech upload, checked by title and duration and confirmed by the agent.
  - **Config:** client versions are configuration, because they age.
  - **Finding the video:** the YouTube results page `ytInitialData`, or SearXNG.
- **Live test**: four uploads loaded in 0.4 to 1.4 seconds each. The RSBN speech only upload matched Factbase and singjupost exactly on 10 words; FOX 5 differed by one; the NBC and ABC uploads included anchor talk.
- **yt-dlp is not used**: it hit HTTP 429 in the test.

## Evidence storage and retention

- Evidence rows and the bundle hash follow the index contract.
- A daily job sets `content_gz` to null for markets finalized more than `EVIDENCE_TEXT_RETENTION_DAYS` (90) ago; url, hashes and dates stay.

## Agent model

- `AGENT_MODEL` via OpenRouter: strict JSON schema, temperature 0, bounded output, cost read from OpenRouter usage (as spec 0008 AC-10), and a daily budget `AGENT_COST_BUDGET_DAILY` (5 USD on devnet). When it is used up, free form markets go to the escalation queue instead of waiting.
- The model's runs cover writing rules, approving user markets (AC-29), checking hints and judging free form evidence; each run is one `agent_runs` row.
- **Candidates** (OpenRouter prices per million tokens in and out, read on 2026-09-24):

  | Model | Price in / out | Note |
  |---|---|---|
  | `anthropic/claude-sonnet-5` | $2 / $10 | the recommended default |
  | `google/gemini-3.8-flash` | $0.75 / $3.75 | cheaper |
  | `anthropic/claude-opus-5.5` | $4 / $20 | the strongest |

  The default is fixed after an evaluation on the acceptance fixtures.
- The model never counts and never sets the value of a data kind.

## Rationale (short)

The free only rule (engineer, 2026-09-20) rules out paid search as the base. SearXNG gave real Google results in the live test. Parallel's free credit makes a cheap safety net, but its model miscounted, so it only finds pages. Two independent transcripts matched word for word under code counting, which is what makes mention markets settle fairly.
