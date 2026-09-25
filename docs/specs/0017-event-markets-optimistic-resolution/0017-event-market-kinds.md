# 0017 child: event market kinds, rules and creation

## Summary

This child defines what can be bet on: ten new kinds of event markets, the rules text every market carries, when trading stops for each kind, how scheduled events drive trading close and cancellation, the exact counting rules for words and posts, how the AI approves every user created market, how users create free form markets, and where the AI factory finds event topics. Every kind trades on the pools of spec 0018 and resolves through the optimistic flow of [0017-optimistic-resolution.md](0017-optimistic-resolution.md).

## Kinds

| Kind | Example question | Source (see adapters child) | Deadline kind | Trading stops | Early proposal |
|---|---|---|---|---|---|
| `truth_posts` | Will Trump post at least 15 times on Truth Social on Sep 25 (US Eastern)? | Truth Social mirror feed | `by_date` | at the window end, or when the count is reached | yes, once the count is reached |
| `mention_count` | Will Trump say "Iran" at least 3 times in his UN speech? | Factbase, then YouTube captions | `scheduled_event` | 5 minutes before the start | no |
| `executive_orders` | Will Trump sign at least 3 executive orders by Friday? | whitehouse.gov presidential actions (same day), Federal Register (confirmation) | `by_date` | at the window end, or when the count is reached | yes, once the count is reached |
| `vote_result` | Will the House pass H.R. 1234 by Oct 31? | House Clerk roll calls, Congress.gov (House votes, Senate record votes in bill and nomination actions), abgeordnetenwatch and DIP for the Bundestag | `by_date` | at the window end, or when it passes | yes, once passed |
| `poll_threshold` | Will the next INSA Bundestag poll show AfD at 30 % or more? | dawum.de | `by_date` (the first matching poll published after creation) | the moment the poll is published | proposal right after publication |
| `sports_result` | Bayern vs Union on Saturday: win, draw or loss? | OpenLigaDB, ESPN, MLB, NHL, jolpica | `scheduled_event` | 5 minutes before kickoff | no |
| `econ_release` | Will US CPI for August be 3.0 % or higher year over year? | BLS, FRED | `scheduled_event` (the release) | 5 minutes before the release | no |
| `hazard` | Will storm Polo reach Category 5 by Sep 30? Will the Kp index reach 7 this week? | NHC, SWPC | `by_date` | at the window end, or when reached | yes, once reached |
| `attention` | Will repo Y be first observed at 130,000 stars or more by Oct 1? | Wikimedia, GitHub, YouTube | `by_date` | at the window end, or when first observed | yes for "first observed" counts (stars, total views), no for daily views |
| `free_form` | Will the summit end with a signed ceasefire by Oct 15? | search and evidence (evidence child) | chosen by the agent | per its rules (window end or event start) | yes, with independent corroboration when a user hint triggered it |

Outcomes are binary by default. Kinds with natural multiple outcomes use up to 8 (sports win, draw and loss; poll ranges; a free form list), partitioned by the spec 0007 validator.

"Trading stops" is enforced by `trading_closes_at` for fixed times and by the keeper's early halt for detections (spec 0018 AC-6). The engine always halts first and proposes second.

## Rules text

Every market stores `rules_text`, written from the template for data kinds and by the agent for `free_form`. It always names:
- the exact question;
- the source and its order;
- the counting rule;
- the window with its time zone;
- the deadline kind and the cancel rule;
- what does not count.

`attention` rules say "first observed at or above X", so an early yes stays final even if the count later drops. The agent sets such thresholds well above the recent daily change, so buying stars or views does not pay. The market panel shows the rules, and the agent evaluates exactly this text.

## Scheduled events

- **Where rows come from:** source calendars (sports fixtures, the FRED release dates for economic data, Bundestag sessions), and the agent for announced speeches, with the announcing link as evidence (the admin can correct it).
- **Close:** a market on an event sets `trading_closes_at` to the event start minus `EVENT_CLOSE_BUFFER_SECS` (300).
- **Status checks:** the engine checks each event's status every 15 minutes before its start and every 5 minutes while it runs (sports status fields, schedule pages, agent checks for speeches).
  - If the start moves earlier, the keeper halts trading at once.
  - A known cancellation also halts trading at once.
- **`cancel_rule`:** a `scheduled_event` market voids with reason 6 when its event is cancelled or moves past `resolve_at`. `resolve_no` exists only on yes/no markets (it resolves to outcome index 1); markets with more outcomes always void. A `by_date` market resolves No at its deadline when nothing happened.

## Counting rules

**Words** (`mention_count`):
- **Tokens:** lower case, Unicode apostrophes normalized to `'`, and words split on anything that is not a letter or a digit (a hyphen splits, so "peace-loving" contains "peace").
- **What counts:** the target word, its plural (`s`, `es`) or its possessive (`'s`, `s'`). Never another form ("peaceful") or a closed compound ("warfare", "postwar").
- **Phrases:** a phrase ("United Nations") matches as consecutive words.
- **Speaker:** only the named speaker's segments count. Factbase is speaker segmented. YouTube captions carry no speakers, so they count only for speech only uploads (the RSBN full speech video type), never for news broadcasts with anchor talk.
- **Source order:** Factbase first, YouTube second. Same outcome on both: propose. Different outcomes: no proposal, escalation.
- **Missing source:** if no speech only upload exists 6 hours after the event, Factbase alone counts. If Factbase is still missing at half the grace, YouTube alone counts.
- **Stability:** a transcript counts only when two fetches at least 1 hour apart have the same `content_sha256` (`transcripts.first_seen_sha256_at`), because transcripts get corrected after they first appear.
- **Live check** (UN speech, 2026-09-22): Factbase, singjupost and the RSBN YouTube captions gave identical counts for 10 words (peace 10, war 10, iran 15, russia 5); a model counted "peace" as 8.

**Posts** (`truth_posts`): own posts, quote posts and reposts count; replies do not. Each post counts once by its id when its timestamp lies inside the window. The engine polls the mirror feed every `TRUTH_POLL_SECS` (600) while such a market is open, and every 60 seconds once the count is within 2 of a threshold. It stores every post seen as evidence, so a post deleted later still counts.

**Economic values**: the first value published on release day counts; revisions never change the outcome.

## AI approval of user markets

Every market a user creates, free form or from a template, is approved or rejected by the agent (`agent_runs.kind = approve`) before it publishes. A rejection shows its reason (`market_drafts.approval_reason`). The checks:
- **Deny list:** death, injury or violence against a named person; private individuals; illegal acts; sexual content; any market that rewards causing its event.
- **Clarity:** the rules name a verifiable public source type and a decidable condition.
- **Resolvability:** the named source can actually settle it (the spec 0006 probe for data kinds).
- **Not already decided:** a search finds no evidence that the outcome is already known (the spec 0008 undecidedness gate for data kinds).
- **Dedup and dates:** the spec 0008 dedup hash, the horizon bounds and the reserve gate (spec 0018 AC-10).

User markets get the normal start share (10 per outcome); the approval is what protects it (the engineer's decision). AI factory drafts pass the same checks.

## Free form creation

1. A signed in user enters a question and an end date (`FREE_FORM_MIN_HORIZON` 1 hour to `FREE_FORM_MAX_HORIZON` 60 days ahead). The web creates a draft (`kind = free_form`, `user_question`, status `pending`).
2. The agent (`write_rules`) writes the question in clear form, `rules_text`, 2 to 8 outcomes, `deadline_kind`, `cancel_rule`, source hints and a location (the event place, else the country, else the world list), and sets the draft to `rules_ready`.
3. The user sees everything and confirms, or edits the question and starts again.
4. The AI approval runs. Approved drafts publish automatically; rejected drafts show the reason. The admin can take any market down.
5. Limits: 5 free form markets per user per day (spec 0009 limiter).

## AI factory event topics

- `topic_seeds` collects ideas hourly: recent `news_items`, the top Polymarket events (Gamma API, ordered by 24 hour volume) and Kalshi events, and upcoming `scheduled_events`.
- Seeds are ranked deterministically and deduplicated against open markets and recent drafts before any model call (spec 0008 AC-1).
- The agent writes its own question and rules; it never copies a question from another platform.
- At most `FACTORY_EVENT_MAX_PER_HOUR` (10) event drafts per hour. The same approval checks apply, plus the reserve gate and the cost budget.

## Map placement

Unchanged:
- A market sits at its event place when known (the UN in New York, a stadium).
- Otherwise it sits at its country (USA for Congress and Trump, Germany for the Bundestag and polls), and it appears in that country's brief.
- Markets without a place go to a world list.

## Rationale (short)

Kinds follow the engineer's order: politics and fast resolving events first, all data kinds included. Trading stops as soon as an outcome can be known, because a pool must halt then (spec 0018 AC-6); the cross check found the gaps (polls, window ends, moved events) that this table now closes. The counting rule follows the engineer's choice (word plus plural and possessive), and the live test showed that code counting on two independent transcripts is reproducible where a model is not. The engineer chose to keep the normal start share for user markets and to protect it with the AI approval instead.
