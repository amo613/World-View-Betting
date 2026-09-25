# 0017. Event markets and optimistic resolution

**Date**: 2026-09-24
**Status**: In Progress

## Summary

This adds markets on real world events that resolve fast: how often Trump posts or says a word, executive orders, votes in Congress and the Bundestag, German polls, sports, economic releases, storms, attention numbers, and free form questions written by the AI or by users. Our AI agent proposes each result with evidence (counted by code, never guessed by a model), a two hour challenge window follows in which position holders can dispute with a bond, and the admin decides disputes. Evidence comes from free sources only: a self hosted search engine (SearXNG, which serves Google results), transcripts from Roll Call Factbase and YouTube captions, and many keyless data APIs tested live. Flight markets get three sources with a median, and every market trades on the parimutuel pools of spec 0018.

## Structure

- [0017-event-market-kinds.md](0017-event-market-kinds.md): the new market kinds, rules text, scheduled events, halt timing, counting rules, AI approval of user markets, free form creation and the AI factory's event topics (supports AC-1 to AC-9, AC-28, AC-29).
- [0017-optimistic-resolution.md](0017-optimistic-resolution.md): the on chain proposal, dispute and bond flow, early proposals, the agent loop, user hints, statuses and the admin queues (supports AC-13 to AC-23).
- [0017-evidence-and-search.md](0017-evidence-and-search.md): SearXNG, the Parallel reserve, page extraction, transcripts, evidence storage, date validation and the agent model (supports AC-10 to AC-12, AC-20).
- [0017-source-adapters.md](0017-source-adapters.md): every new data adapter with endpoint, key, limit, cadence and parser, UCDP as a display feed, plus the three source flight median (supports AC-1, AC-24, AC-25, AC-30).
- [0017-acceptance-script.md](0017-acceptance-script.md): source probes, offline fixtures and the devnet run over every path (supports AC-26).

## Requirements

**User stories**:
- As a bettor, I want markets on politics and fast events that resolve within hours, with the rules visible, and a way to challenge a wrong result before payout.
- As a user, I want to create my own event market by typing a question and an end date, and get a clear yes or no with a reason.
- As a user, I want to hand the agent a link that proves a result.
- As the team, I want the AI to resolve these markets from free sources with evidence and deterministic counting, with a dispute and admin safety net, so nothing hangs and wrong results can be corrected.

**Acceptance criteria** (the contract):
- **AC-1**: `markets.kind` distinguishes `price`, `quake`, `fire`, `flights` (existing kinds) and the new `truth_posts`, `mention_count`, `executive_orders`, `vote_result`, `poll_threshold`, `sports_result`, `econ_release`, `hazard`, `attention`, `free_form`. Every new data kind has a template (spec 0009 mechanism) bound to a live adapter; the AI factory and users can create it. All markets trade on pools (spec 0018) with up to 8 outcomes where the kind allows it.
- **AC-2**: Every market stores `rules_text`, `deadline_kind` (`by_date` or `scheduled_event`), `cancel_rule` (`resolve_no` or `void`) and `resolution_mode`. The new data kinds and `free_form` are `optimistic`; `price`, `quake`, `fire`, `flights` stay `direct`. The market panel shows the rules, and the agent evaluates exactly this text.
- **AC-3**: A `scheduled_event` market references a `scheduled_events` row.
  - **Close:** trading closes `EVENT_CLOSE_BUFFER_SECS` (300) before the event start. If the start moves earlier, the keeper halts trading at once.
  - **Cancellation:** a known cancellation halts trading at once. A cancelled event, or one moved past the market's `resolve_at`, voids the market with reason 6 `event_cancelled` (refunds per spec 0018 AC-8).
  - **`resolve_no`:** allowed only on yes/no markets (outcome index 1); a market with more outcomes always voids on cancellation.
  - **`by_date`:** a market resolves No at its deadline if the event did not happen.
- **AC-4**: Free form creation. A signed in user enters a question and an end date; a draft is created. The engine's agent writes `rules_text`, the outcomes (2 to 8), `deadline_kind`, `cancel_rule`, source hints and a location (the event place, else the country). The user sees and confirms them. The AI approval of AC-29 decides, and an approved market publishes automatically. The admin can take any market down. The flow is asynchronous (draft plus polling, like spec 0009 AC-7).
- **AC-5**: The AI factory drafts event markets from `topic_seeds`: news, the top Polymarket and Kalshi events by 24 hour volume (ideas only, never a copied question), and calendars (economic releases, fixtures, sessions, announced speeches). At most `FACTORY_EVENT_MAX_PER_HOUR` (10) event drafts per hour, plus the reserve gate (spec 0018 AC-10) and the cost budget (spec 0008 AC-10).
- **AC-6**: Per user limits via the spec 0009 limiter: 5 free form markets per day; 10 link hints per hour, at most 3 per market.
- **AC-7**: Mention counting is deterministic code, never a model.
  - **Match rule:** a case insensitive whole word match of the target word plus its plural and possessive (`war`, `wars`, `war's`), never other forms or compounds (`warfare`, `postwar`), counting only the named speaker's words.
  - **Source order:** Factbase (speaker segmented) first, then YouTube captions of a speech only upload. Same outcome on both: the agent proposes. Different outcomes: no proposal, escalation.
  - **One source missing:** if no speech only upload exists 6 hours after the event, Factbase alone counts; if Factbase is still missing at half the grace, YouTube alone counts.
  - **Stability:** a transcript is counted only when two fetches at least 1 hour apart have the same `content_sha256`.
- **AC-8**: Truth Social counts include every post on the profile (own posts, quote posts, reposts), not replies, counted by unique post id with a timestamp inside the market window (US Eastern day for day markets). The engine polls the mirror feed every 10 minutes while such a market is open, every 60 seconds once the count is within 2 of a threshold, and stores every post seen as evidence, so a post deleted later still counts.
- **AC-9**: Economic release markets resolve on the first published value of the release day; later revisions never change the outcome.
- **AC-10**: Every proposal carries an evidence bundle: `evidence` rows (url, source kind, fetch time, HTTP status, sha256 of the content, extracted text compressed, detected event date). The bundle hash goes on chain. Evidence whose detected event date lies outside the market window is rejected and never used. Text copies are deleted 90 days after the market finalizes; url, hash and dates stay.
- **AC-11**: Transcripts are stored once per source and reference with speaker segments; every market on the same event uses the same stored transcript, and counting runs on it.
- **AC-12**: Search uses a self hosted SearXNG (its own Railway service, JSON on, limiter off). Parallel.ai is used only when SearXNG returns nothing and `PARALLEL_API_KEY` is set. Page text comes from a Rust readability extraction. YouTube captions come from the InnerTube player endpoint with the iOS client (Android fallback), no API key.
- **AC-13**: The program holds one `Proposal` account per market and round, and one bond escrow per market.
  - **Signers:** `propose_outcome` needs the keeper authority (or the admin) and an Ed25519 attestation by `Config.oracle_pubkey` over (domain `GEVPROP1`, program, market, round, outcome, observed value, evidence hash). This is the same two key discipline as the direct `resolve` of spec 0007 AC-4.
  - **Scope:** only `optimistic` markets, only while `Market.proposal_live` is false, at or after `resolve_at` or early (AC-15).
  - **Bond:** the program fixes `bond = max(Config.proposal_bond, Config.bond_pot_bps * P)` (10 tUSDC or 1 % of the pot, whichever is higher), stores it in the proposal, and draws it from the `seed_reserve` (spec 0018 AC-3) into escrow.
  - **Records:** the outcome, observed value, evidence hash and `challenge_ends_at = proposed_at + Config.challenge_window_secs` (2 hours; devnet may set minutes). It sets `proposal_live` and increments `proposal_round`.
  - **Order:** the engine halts trading before it proposes, so a halt never depends on a proposal succeeding.
- **AC-14**: `dispute_proposal` is callable only by a wallet whose position in that market has at least 1 tUSDC remaining cost basis, signed by the main wallet (never a session key), before `challenge_ends_at`, once per proposal. It escrows a bond equal to the proposal's stored `bond`; the reason text is stored off chain and its sha256 on chain.
- **AC-15**: Early proposal: allowed only when the outcome can no longer flip.
  - **When:** a `by_date` market whose monotonic condition is already met, or a scheduled event that has finished.
  - **`attention` markets:** their rules say "first observed at or above", so an early yes stays final even if the count later drops.
  - **Effect:** an early proposal suspends trading in the same instruction. If the admin overturns or rejects it before trading close, trading resumes and a later round may propose again.
- **AC-16**: `finalize_proposal` is permissionless after `challenge_ends_at` with no dispute. It resolves the market to the proposed outcome (payout per spec 0018 AC-7), returns the proposer bond to the reserve and clears `proposal_live`.
- **AC-17**: `decide_dispute` is admin only.
  - **`upheld`:** the proposal stands.
  - **`overturned`:** the admin sets the outcome.
  - **`rejected`:** premature; no outcome is known yet. The market returns to Open before trading close, else it waits for a new round at `resolve_at`.
  - **`void`:** reason 3 `admin_void`, both bonds returned.
  - **Bonds:** the side that was right gets its bond plus half of the other side's bond, and the other half goes to the reserve. The proposal counts as right under `upheld`, the disputer under `overturned` or `rejected`.
- **AC-18**: `expire_dispute` is permissionless once `disputed_at + Config.dispute_timeout_secs` (72 hours) passes without a decision: the market voids with reason 7 `dispute_timeout`, both bonds are returned, refunds per spec 0018 AC-8.
- **AC-19**: With no proposal, the agent keeps trying until `resolve_at + hold(kind) + RESOLUTION_GRACE_SECS` (24 hours, spec 0007); the grace starts when the kind's hold ends. At half the grace the market appears in the admin escalation queue (the admin may propose). After the grace the market voids (`void_non_resolvable`).
  - **Void guard:** `force_void` (spec 0007 AC-7) and the keeper's `void_market` are rejected while a proposal is live, because finalize and expiry already keep the market alive. An admin takedown (spec 0015) returns the live bonds in the same instruction.
  - **Startup check:** the engine verifies that `force_void_timeout_secs` exceeds the longest hold plus the grace, the challenge window and the dispute timeout.
- **AC-20**: The agent computes data kinds by code from their named sources and proposes with the evidence snapshot. For `free_form` an LLM (`AGENT_MODEL` via OpenRouter) judges the evidence found by search plus user hints, and proposes only with at least one dated evidence item inside the window. Every run is stored in `agent_runs` (model, prompt, response, evidence ids, counts, verdict, cost). When `AGENT_COST_BUDGET_DAILY` (5 USD on devnet) is used up, pending free form markets go to the escalation queue.
- **AC-21**: User hints: a signed in user submits a link through a web route. An `evidence` row with origin `user_hint` and status `pending` is created, the engine fetches and snapshots it, and the agent checks it within 5 minutes. A hint that proves an early outcome triggers an early proposal only if the agent also finds, itself, a supporting item on another registrable domain; otherwise the market is escalated.
- **AC-22**: The market panel and the portfolio show the resolution status (open, halted, proposed with countdown, disputed, final, voided) with the proposed outcome, observed value and evidence list, updated live over the existing WebSocket. The dispute button appears only for position holders who meet AC-14.
- **AC-23**: The admin console has a dispute queue (proposal, dispute reason, evidence, agent run) with uphold, overturn, reject and void actions, and an escalation queue (sources disagree, no evidence at half grace, budget used up). An open dispute raises an alarm in the console after 24 and after 48 hours.
- **AC-24**: Flight markets resolve on the median of adsb.lol, adsb.fi and OpenSky (airborne aircraft, position at most 60 seconds old, the same circle). With exactly two answers the median is their mean, rounded down. With fewer than 2 answers the spec 0007 ladder retries.
- **AC-25**: Every adapter in [0017-source-adapters.md](0017-source-adapters.md) is a `feeds` catalog row with a live status, a pure parser tested against saved fixtures, and a poll cadence inside its documented limit.
- **AC-26**: The acceptance script of [0017-acceptance-script.md](0017-acceptance-script.md) passes: source probes, offline fixtures, and a devnet run with short windows over every resolution path and the pool paths of spec 0018, using the UI's own numbers. The feature is done only when the script passes and the engineer has clicked one market per path.
- **AC-27**: Startup validation fails fast when `SEARXNG_URL`, `AGENT_MODEL` or `CONGRESS_GOV_API_KEY` is missing. `PARALLEL_API_KEY`, `BUNDESTAG_DIP_API_KEY` and `UCDP_API_KEY` are optional; without them their adapters report `planned` and stay off.
- **AC-28**: Halt timing per kind:
  - `by_date` markets close at the end of their window.
  - `poll_threshold` markets halt the moment the matching poll is published, and the agent then proposes.
  - Every other early detection halts first and proposes second (AC-13).
- **AC-29**: AI approval of every user created market (free form and template). Before publishing, the agent approves or rejects the market with a reason shown to the user. Its checks:
  - **Deny list:** death, injury or violence against a named person, private individuals, illegal acts, sexual content, markets that reward causing their event.
  - **Clarity:** the rules name a verifiable public source type and a decidable condition.
  - **Resolvable:** the source can actually settle it.
  - **Not already decided:** no evidence that the outcome is already known.
  - **Dedup and dates.**
- **AC-30**: UCDP is also a display source (the engineer's request), inside the existing views with no new layer, toggle or label. Its verified conflict events join the existing `conflict` layer, which applies a per source window (GDELT 7 days, UCDP 90 days). The conflict card shows their full data (sides, violence type, deaths with civilians, place, dates, source headline). The country brief's conflict block gains the UCDP figures (events and deaths by type, trend, top conflicts, latest events). UCDP deaths feed the instability index's conflict component. New monthly releases arrive automatically. See the display section of [0017-source-adapters.md](0017-source-adapters.md).

## Decision

**Chosen option**: On chain optimistic resolution with admin arbitration. Only our agent (and the admin) proposes, with a second signature by the oracle key; position holders with at least 1 tUSDC at stake dispute. Data kinds are counted by code, and the evidence stack is free and self hosted. It amends specs 0006, 0007, 0008 and 0009 and builds on the pools of spec 0018.

**Implementation skills**: `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`) · `searxng-search` (`ypares/agent-skills`, `.agents/skills/searxng-search/`) · `parallel-web-search` and `parallel-web-extract` (`parallel-web/parallel-agent-skills`, `.agents/skills/parallel-web-search/`, `.agents/skills/parallel-web-extract/`) · `youtube-transcript` (`intellectronica/agent-skills`, `.agents/skills/youtube-transcript/`)

**Amendments to earlier specs**:
- **0006 AC-5** ("no language model resolves"): for `optimistic` markets the agent proposes, and a model may judge `free_form` evidence. Finality comes from the challenge window and the admin, never from the model alone. Data kinds stay pure code.
- **0007 AC-1, AC-4:** `optimistic` markets resolve through `finalize_proposal` or `decide_dispute`, not the attested `resolve`, which stays for `direct` markets. Proposals carry their own oracle attestation.
- **0007 AC-7, AC-13:** `force_void` and keeper voids wait while a proposal is live. Void reasons gain 6 `event_cancelled` (keeper) and 7 `dispute_timeout` (permissionless `expire_dispute`).
- **0007 AC-10:** only an admin hold pauses the ladder; an early halt resolves normally (spec 0018 AC-6).
- **0008 AC-2, AC-9:** the factory also drafts event questions and up to 8 outcomes. The vault gate becomes the reserve gate (spec 0018).
- **0005 and 0016 (map layers, ingest):** UCDP points join the existing `conflict` layer with a per source window, and the country brief's conflict block gains the UCDP figures. **0006 AC-10:** UCDP deaths become an input of the display only instability index.
- **0009 AC-3, AC-12:** `free_form` markets carry user written questions, cleaned by the agent and approved or rejected by it (AC-29), with the admin takedown as the last guard.

## Cross child contracts

**Data model (target)**:
- `scheduled_events`: `id`, `kind` (speech, press_conference, match, race, data_release, legislative_session, poll_publication, other), `title`, `subject`, `starts_at`, `ends_at`, `latitude`, `longitude`, `country`, `source`, `external_ref`, `status` (scheduled, live, finished, cancelled, postponed), `status_checked_at`; unique (`source`, `external_ref`).
- `transcripts`: `id`, `scheduled_event_id` (nullable FK), `source` (factbase, youtube, other), `source_ref`, `title`, `event_date`, `segments` (jsonb list of speaker, start seconds, text), `speech_only`, `word_count`, `content_sha256`, `first_seen_sha256_at`, `fetched_at`; unique (`source`, `source_ref`).
- `evidence`: `id`, `market_id` (FK), `proposal_id` (nullable FK), `origin` (agent, feed, user_hint, admin), `submitted_by_wallet`, `url`, `registrable_domain`, `source_kind` (web_page, feed_snapshot, transcript, search_result, api_response), `transcript_id` (nullable FK), `fetched_at`, `http_status`, `content_sha256`, `content_gz` (bytea, nulled 90 days after finalization), `title`, `event_date_detected`, `excerpt`, `review_status` (pending, checked, rejected, used), `review_note`, `created_at`; index (`market_id`, `created_at`).
- `market_proposals`: `id`, `market_id` (FK), `round`, `proposal_pubkey`, `proposer_pubkey`, `outcome_index`, `observed_value`, `evidence_bundle_sha256`, `bond_amount`, `proposed_at`, `challenge_ends_at`, `is_early`, `status` (in_challenge, disputed, finalized, overturned, rejected, voided), `finalized_at`, `agent_run_id` (FK), `tx_sig`, `slot`; unique (`market_id`, `round`).
- `market_disputes`: `id`, `proposal_id` (unique FK), `disputer_pubkey`, `bond_amount`, `reason`, `reason_sha256`, `evidence_id` (nullable FK), `disputed_at`, `decision` (upheld, overturned, rejected, voided, timed_out), `decided_outcome_index`, `decided_by` (FK users), `decided_at`, `decision_note`, `payout_disputer`, `payout_proposer`, `protocol_cut`, `alarm_level` (0, 24, 48), `tx_sig`, `slot`.
- `agent_runs`: `id`, `market_id` (FK), `kind` (propose, check_hint, early_check, recheck, write_rules, approve), `started_at`, `finished_at`, `model`, `prompt`, `response`, `evidence_ids`, `counts` (jsonb), `verdict` (propose, no_evidence, not_yet, sources_disagree, escalate, approved, rejected, error), `reason`, `outcome_index`, `observed_value`, `cost_usd`, `error`.
- `topic_seeds`: `id`, `source` (news, polymarket, kalshi, calendar), `title`, `url`, `external_ref`, `score`, `fetched_at`, `draft_id` (nullable FK); unique (`source`, `external_ref`).
- `markets` gains `kind`, `resolution_mode`, `rules_text`, `deadline_kind`, `cancel_rule`, `scheduled_event_id`. `market_drafts` gains the same rule fields plus `user_question`, `topic_seed_id`, `approval_reason`. `resolutions` gains `proposal_id` and `path` (direct, optimistic, admin). `refund_reason` gains `event_cancelled` and `dispute_timeout`.

**Program (on top of spec 0018's fresh program)**:
- **`Config`** gains `proposal_bond`, `bond_pot_bps` (100), `challenge_window_secs`, `dispute_timeout_secs`.
- **`Market`** carries `resolution_mode`, `proposal_round`, `proposal_live` and `hold_kind` (spec 0018).
- **`Proposal` PDA** (`["proposal", market, round]`): `market`, `round`, `proposer`, `outcome`, `observed_value`, `evidence_hash`, `bond`, `proposed_at`, `challenge_ends_at`, `is_early`, `status`, `disputer`, `dispute_bond`, `reason_hash`, `disputed_at`, `decision`, `decided_outcome`, `decided_at`.
- **Bond escrow:** token account PDA `["bond_escrow", market]`, authority the Config PDA; its amount always equals the live bonds.
- **Instructions:** `propose_outcome` (keeper or admin plus the `GEVPROP1` oracle attestation), `dispute_proposal`, `finalize_proposal`, `decide_dispute` (upheld, overturned, rejected, void), `expire_dispute`.
- **Void guard:** `force_void` and keeper `void_market` reject while `proposal_live`; the admin takedown returns live bonds. The void reason allowlist adds 6 (keeper) and 7 (`expire_dispute`).
- **Events** for the mirror: `ProposalCreated`, `ProposalDisputed`, `ProposalFinalized`, `DisputeDecided`, `DisputeExpired`.
- **Evidence bundle hash:** sha256 over the concatenation of the raw 32 byte `content_sha256` digests of the proposal's evidence rows with `review_status = used`, deduplicated and sorted ascending.

**Configuration**:
- Required: `SEARXNG_URL`, `AGENT_MODEL`, `CONGRESS_GOV_API_KEY` (present in `.env.local`).
- Optional: `PARALLEL_API_KEY`, `BUNDESTAG_DIP_API_KEY`, `UCDP_API_KEY` (present in `.env.local`).
- Existing: `FRED_API_KEY`, `OPENROUTER_API_KEY`.
- On chain: `Config.force_void_timeout_secs` rises from 72 hours to 7 days on the fresh program. The startup check needs it above the longest hold (24 hours) + the grace (24 hours) + the challenge window (2 hours) + the dispute timeout (72 hours) = 122 hours. The keeper's grace still voids unresolvable markets after 24 hours; `force_void` is only the backstop for a dead keeper.
- Engine settings: `FACTORY_EVENT_MAX_PER_HOUR` (10), `TRUTH_POLL_SECS` (600, 60 near a threshold), `EVENT_CLOSE_BUFFER_SECS` (300), `EVIDENCE_TEXT_RETENTION_DAYS` (90), `HINT_CHECK_SECS` (300), `AGENT_COST_BUDGET_DAILY` (5 USD on devnet), `FREE_FORM_MIN_HORIZON` (1 hour), `FREE_FORM_MAX_HORIZON` (60 days), and the hint and free form limits (AC-6).

## Value sourcing

| Action | Value | Source |
|---|---|---|
| Market panel | rules shown to users | `markets.rules_text` (template for data kinds, agent for `free_form`) |
| Create | kind, resolution mode, deadline kind, cancel rule | the template, or the agent's `write_rules` run, confirmed by the user |
| Create (user) | approve or reject, and why | the agent's `approve` run (`agent_runs.verdict`, `reason`), copied to `market_drafts.approval_reason` |
| Scheduled market | trading close | `scheduled_events.starts_at - EVENT_CLOSE_BUFFER_SECS` into `markets.trading_closes_at`; moved earlier → keeper halt |
| Cancel check | cancelled or moved | `scheduled_events.status` and `starts_at` against `markets.resolve_at`, then `markets.cancel_rule` (binary only for `resolve_no`) |
| By date market | trading close | the binding `params.window_end` into `markets.trading_closes_at` |
| Mention count | words, speaker, threshold | binding `params.words`, `params.speaker` (template or user input), outcome ranges (spec 0007 partition) |
| Mention count | the text counted | `transcripts.segments` of the event, stable per AC-7 (Factbase first, YouTube second, single source fallback) |
| Post count | window and time zone | binding `params.window_start`, `params.window_end`, `params.tz` (`America/New_York` for day markets) |
| Post count | the posts | `evidence` rows from the mirror poller (post id, timestamp) |
| Economic release | the value | the adapter's release day value, stored as evidence and as `resolutions.observed_value` |
| Propose | bond | `max(Config.proposal_bond, Config.bond_pot_bps * P)` at proposal time, stored in `Proposal.bond` |
| Propose | challenge end | `proposed_at + Config.challenge_window_secs` |
| Propose | hold before proposing | the per kind hold table in [0017-optimistic-resolution.md](0017-optimistic-resolution.md) |
| Propose | evidence hash | the bundle hash rule above |
| Propose | oracle co signature | the engine's oracle key signs `GEVPROP1` over the proposal fields |
| Dispute button | eligibility | on chain `Position` cost basis of at least 1 tUSDC; the UI reads `positions.cost_basis` from the mirror |
| Dispute | bond | `Proposal.bond` |
| Status panel | countdown, outcome, value | `market_proposals.challenge_ends_at`, `outcome_index`, `observed_value` |
| Status panel | evidence list | `evidence` rows of the market (title, url host, `event_date_detected`, `excerpt`) |
| Escalation queue | which markets | `agent_runs.verdict` in (`sources_disagree`, `escalate`), no proposal at half grace, or the daily budget used up |
| Dispute alarms | when | `market_disputes.disputed_at` plus 24 and 48 hours, stored in `alarm_level` |
| Hint early proposal | corroboration | a second `evidence` row found by the agent with a different `registrable_domain` |
| Hints and free form | limits | the spec 0009 limiter (`market_creation_grants` pattern) keyed by user |
| Factory | hourly cap | `FACTORY_EVENT_MAX_PER_HOUR` |
| Flight market | circle, sources | binding `params.lat`, `params.lon`, `params.radius_nm`; the three adapters at resolution; mean of two when only two answer |
| Decision | bond payouts | computed on chain from both bonds (AC-17), mirrored in `market_disputes` |
| Conflict card (UCDP point) | sides, violence type, deaths, place, dates, source | `map_events.props` of `conflict` layer rows with source `ucdp`, from the UCDP event fields |
| Brief conflict block (UCDP figures) | events and deaths by type, trend, top conflicts, latest events | aggregates over the country's `conflict` rows with source `ucdp` (last 90 days and the 90 before) |
| Instability index | UCDP conflict input | per country UCDP deaths of the last 90 days, weighted by the versioned index config |

## Critical test scenarios

- **Happy path:** `truth_posts` market, polled posts, halt, proposal with the oracle signature, window passes, finalize, claims, verifies **AC-8**, **AC-13**, **AC-16**.
- **Two keys:** a proposal without the oracle attestation is rejected, and the keeper cannot reopen trading, verifies **AC-13**.
- **Decisions:** dispute upheld, overturned and rejected with exact bond payouts; the bond scales to 1 % of a large pot, verifies **AC-14**, **AC-17**.
- **Early proposal:** trading halts; a rejection before close resumes trading; a later round proposes, verifies **AC-15**.
- **Expiry and the void guard:** expiry after the dispute timeout voids with reason 7, and `force_void` is rejected while the proposal is live, verifies **AC-18**, **AC-19**.
- **Scheduled events:** trading closed 5 minutes before the start; a moved earlier start halts; a cancelled event voids with reason 6; `resolve_no` is rejected on a three outcome market, verifies **AC-3**.
- **Poll:** publication halts trading at once, verifies **AC-28**.
- **Mention fixture:** Factbase, singjupost and YouTube counts identical; different outcomes escalate; a missing video falls back to Factbase after 6 hours; an unstable transcript is not counted, verifies **AC-7**, **AC-11**, **AC-23**.
- **Wrong year evidence** is rejected, verifies **AC-10**.
- **Auth:** a wallet with less than 1 tUSDC at stake, and a session key, cannot dispute; a user over the hint limit gets 429, verifies **AC-6**, **AC-14**, **AC-21**.
- **Hint:** an early proposal from a hint without independent corroboration escalates instead, verifies **AC-21**.
- **Free form and user templates:** approval and publishing; rejection by the deny list and by "already decided", each with a reason, verifies **AC-4**, **AC-29**.
- **Budget:** a used up daily agent budget escalates free form markets, verifies **AC-20**.
- **Flights:** the median with one source down resolves on the mean of two; with two down it retries, verifies **AC-24**.
- **The whole list** runs in the acceptance script, verifies **AC-26**.

## Build plan

Runs after spec 0018's pool program (the devnet reset). Tracer Bullet: one optimistic kind end to end first, then thicken.

1. Migration part 1: `kind`, `resolution_mode`, rule columns, `evidence`, `market_proposals`, `market_disputes`, `agent_runs`, the enums and refund reasons, satisfies **AC-1**, **AC-2**, **AC-10**.
2. Program: `Proposal`, bond escrow, the bond sizing, the `GEVPROP1` attestation, the five instructions with the four decisions, the void guard, and admin only reopening. LiteSVM tests for bond math, holder only dispute with the 1 tUSDC floor, main wallet only, window edges, early suspend and resume, expiry and void guard, satisfies **AC-13**, **AC-14**, **AC-15**, **AC-16**, **AC-17**, **AC-18**, **AC-19**.
3. Tracer thread `truth_posts`:
   - the mirror feed adapter and a poller that stores posts as evidence (10 minutes, 60 seconds near a threshold), plus counting;
   - halt first, then the agent proposes with the oracle signature;
   - the finalize crank and the chain mirror of the proposal events;
   - web: the rules and status panel and the dispute button; the admin dispute queue with alarms;
   - a devnet run of the undisputed and the disputed path.

   Satisfies **AC-8**, **AC-16**, **AC-17**, **AC-22**, **AC-23**, **AC-25**.
4. Scheduled events and mention markets: `scheduled_events`, `transcripts`, the Factbase parser, the YouTube caption fetch in Rust, the counting rule, source priority with the single source fallback and the stability check, escalation, the close buffer and the moved start halt, and the cancel rule, satisfies **AC-3**, **AC-7**, **AC-11**, **AC-23**.
5. Evidence and search: the SearXNG service, readability extraction, date validation, the hints route with limits and corroboration, the retention job, and the Parallel reserve, satisfies **AC-6**, **AC-10**, **AC-12**, **AC-21**.
6. Early proposals, halt timing per kind, and the no proposal ladder with the hold based grace and the startup timeout check in the engine, satisfies **AC-15**, **AC-19**, **AC-28**.
7. The remaining data kinds and their templates (executive orders, votes, polls, sports, economy, hazards, attention with "first observed"), with poll cadences inside the limits, satisfies **AC-1**, **AC-9**, **AC-25**.
8. Free form markets and the AI approval of all user markets: the creation flow, rule writing, approval with reasons, the admin takedown, the agent judgment with `AGENT_MODEL`, and the daily budget, satisfies **AC-4**, **AC-6**, **AC-20**, **AC-29**.
9. Factory event topics: `topic_seeds`, Polymarket and Kalshi trends, calendars, the hourly cap, satisfies **AC-5**.
10. The flight median over three sources, satisfies **AC-24**.
11. UCDP display feed: the `conflict_ucdp` job writing into the existing `conflict` layer with per source windows, backfill and monthly updates, the conflict card fields, the brief's conflict block, and the index input, satisfies **AC-30**.
12. The acceptance script complete, startup validation, and the engineer's click through, satisfies **AC-26**, **AC-27**.

## Migration plan

**Strategy**: additive on top of spec 0018's devnet reset (no old market data remains to transform).
**Phases**:
1. Migration part 1 with the tracer slice; the later tables (`scheduled_events`, `transcripts`, `topic_seeds`) land with the slices that use them.
2. A program upgrade on the fresh program id adds the optimistic instructions; `Config` gets the new fields through `update_config`.
**Rollback**: every table is new and every column nullable, so a failed slice reverts by dropping its own additions. The program upgrade can redeploy the previous build of the same id.
**Risks**: SearXNG on a data center IP may get blocked by Google sooner than on the engineer's home line (Brave and Bing engines and the Parallel reserve cover it).

## Consequences

**Positive**:
- Politics and fast event markets become possible, created by the AI and by users, on free sources only.
- Counting by code on two transcript sources, which matched exactly in the live test (10 of 10 words), makes mention markets defensible.
- Wrong results can be challenged before payout; nothing hangs (the hold based grace, expiry and the guarded force void).
- Proposals need two keys; disputes need real stake and a bond that grows with the pot, so griefing a missing admin does not pay.

**Negative / tradeoffs**:
- Only our agent proposes and only position holders dispute. A wrong proposal that favors every holder has no one with a reason to dispute it; with pools this moves money between traders, never from the platform.
- The admin is a single arbiter, and the keeper and oracle keys run on the engine on devnet; both need hardening before mainnet.
- Several sources are unofficial or fragile: the Truth Social mirror, ESPN's alternate host, the Factbase page layout, and the YouTube InnerTube client versions can change without notice.
- Free form markets bring content risk; the AI approval and the admin takedown are the guards.
- New infrastructure: a SearXNG service, plus an LLM cost for free form rules, approval and judgment (capped per day).

**Neutral**:
- Amends specs 0006, 0007, 0008 and 0009 (listed under Decision); depends on spec 0018.
- Four new agent skills and the `congressgov` MCP server are installed but not yet recorded in `AGENTS.md`.

## Follow-up

- [ ] Before mainnet: a separate agent key with its own bond account instead of the keeper key and the shared reserve (the engineer's explicit request); time locked admin actions and a multisig admin.
- [ ] Replace admin arbitration with a decentralized path later (for example a vote by stakers or a bonded escalation game).
- [ ] The engineer requests a personal Bundestag DIP key by email (abgeordnetenwatch covers votes until then).
- [ ] `/sync`: record the skills `parallel-web-search`, `parallel-web-extract`, `searxng-search`, `youtube-transcript` and the `congressgov` MCP server in `AGENTS.md`; OpenRouter needs no skill.
- [ ] Evaluate `AGENT_MODEL` candidates on the acceptance fixtures: anthropic/claude-sonnet-5 (recommended), google/gemini-3.8-flash (cheaper), anthropic/claude-opus-5.5 (strongest).
- [ ] License cleanup stays later: adsb.fi, OpenSky, Open-Meteo and MLB are non commercial by their terms.
- [ ] Watch Google blocking of the Railway SearXNG and the ESPN host; the probes keep the fallbacks tested.

## Rationale

Reasoning, options, the live research evidence and the cross check: see [rationale.md](rationale.md).
