# 0013. Chat and social layer

**Date**: 2026-09-20
**Status**: In Progress

## Summary

This makes the product social: chat in a market room or the one global room, a live activity feed, presence (who is here), and a light personalized "for you" feed. It reuses the realtime fan out from spec 0012 (chat, presence, and the feed are new channels on it, not a second system) and the chat and moderation tables already in spec 0002. The whole app stays viewable without a login; only chat (reading and posting) and trading need a signed in user. Chat is plain text in v1 but the model is built so reactions, mentions, and media can be added later without a rewrite.

## Requirements

**User stories**:
- As a bettor, I want to chat in a market or a global room and see who is around, so betting feels social and sticky.
- As a visitor, I want to browse the whole map and every market without signing in, and sign in only when I want to chat or trade.
- As a user, I want a feed that surfaces what matters to me (markets I hold, big moves, resolutions) without drowning me in noise.
- As an admin, I want bad messages reported to a queue, and the power to hide a message or ban a user.

**Acceptance criteria** (the contract):
- **AC-1**: Chat has exactly one global room (seeded by the spec 0002 migration) plus one room per market, created get or create on first open (the chat service owns this, and a market open may pre create it); a signed in user can open any room, read its history, and post. (reuse spec 0002 `chat_rooms`)
- **AC-2**: The whole app is viewable without a login (markets, map, prices, and the global activity ticker), but chat is only visible and postable to a signed in user, and trading requires a sign in. An anonymous socket gets the public market and map channels (spec 0012) but not chat, presence, or the personalized feed.
- **AC-3**: A signed in, not banned user posts a plain text message to a room; it persists to `chat_messages` and is delivered live to everyone in that room over the spec 0012 fan out (a `chat:{room}` event channel, never conflated). The channel carries two event kinds, a new `message` and a `message_hidden` tombstone (AC-11); both are ordinary delivered events, so nothing is dropped. v1 is text only; the message model and channel are structured so reactions, mentions, and media can be added later without a rewrite.
- **AC-4**: Opening a room shows recent history (a cursor paginated read of `chat_messages`, hidden messages excluded), then live messages; a reconnect re snapshots per spec 0012.
- **AC-5**: Each room shows a live "who is here" roster of the currently connected signed in users and a typing indicator. Presence is a distinct per room registry keyed `presence:{room}` (covering the global room and every market room) over the authenticated `chat:{room}` subscribers, modeled on but separate from the spec 0012 viewer count registry (which counts all connections, anonymous included, per market). It is display only, never a money input, and each entry decays with the heartbeat TTL.
- **AC-6**: A user appears in chat and presence by their wallet address (shortened for display), whatever the wallet provider (Phantom, Solflare, or a Privy embedded wallet, all via Privy); `users.handle` is optional and, when set, shows instead.
- **AC-7**: A global activity feed shows market events (new markets, resolutions, and large trades, where "large" is a configured minimum size `TICKER_LARGE_TRADE_MIN`, or the top N by size per window) as a live ticker built from the spec 0012 channels; it is visible without a login. It occupies its own restrained surface (a distinct strip or a tab in the spec 0003 ticker shell, not merged into the news ticker), to stay uncluttered.
- **AC-8**: A signed in user also gets a "for you" feed over a `user:{id}:feed` channel: a server ranked list from candidates (markets they hold or have traded, the categories and regions of those markets, and trending or high impact markets), capped per source, scored by a light, transparent, versioned weighted formula over recency (time decay on the event), affinity (the user holds or traded the market, or its category or region matches theirs), impact (trade size or market volume), and velocity (recent trade rate from the spec 0012 channels), then filtered for diversity (at most `FEED_MAX_PER_CATEGORY` per category and `FEED_MAX_PER_SOURCE` per source) and dedup, and capped at `FEED_MAX_ITEMS`. It recomputes and pushes on a relevant event (a trade, a new market, or a resolution touching a candidate) and on a periodic refresh, from a precomputed candidate cache. A user with no positions cold starts on the trending and global candidates. The weights live in versioned config and any feed cites the config version; the formula is expandable later.
- **AC-9**: Every post passes send time protections: an `is_banned` check (rejected), an own rate limiter keyed on the authenticated user id (Redis, consistent with the faucet and spec 0012, not per IP since chat is authenticated), and a lightweight word deny list; a message failing these is rejected with a clear error, not silently dropped.
- **AC-10**: A signed in user reports a message; the report persists (a new `chat_reports` table) into an admin queue that feature 16 acts on. A report is a flag, distinct from an admin action.
- **AC-11**: An admin hides a message (a soft delete via `chat_messages.is_deleted` and `deleted_by`, recorded as `moderation_actions.action = 'delete'`, since the spec 0002 enum has no separate `hide`) and can ban a user (`users.is_banned`), each writing a `moderation_actions` row (spec 0002). Hiding appends a `message_hidden` event on `chat:{room}` (AC-3) so the message is removed live from every connected client, and it is excluded from history (AC-4); a banned user cannot post. Admin is the authority; creators do not moderate in v1. (The admin UI itself is feature 16.)
- **AC-12**: All authorization (who may read chat, who may post, who may report, who may moderate) is enforced in the engine and web API, never the client; a tampered request cannot post while banned, read chat while logged out, or moderate without admin.
- **AC-13**: Chat, presence, and the feed are new channel types on the spec 0012 fan out (event channels for chat and the feed, a presence channel per room), reusing its snapshot then delta protocol, backpressure, connection limits, and horizontal scale; this spec adds no second realtime system.
- **AC-14**: The message and feed models are additive ready: reactions, `@mentions` with notifications, media attachments, a persistent watchlist, and a persistent notification inbox are later additive migrations and channels, not a v1 rewrite. v1 ships text chat, presence, the global ticker, and the for you feed.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: chat, presence, and both feeds as new channels on the spec 0012 fan out, reusing the spec 0002 chat and moderation tables, text only in v1 with an additive expansion path, a simple transparent versioned "for you" ranker, reactive reporting plus proactive send protections with the admin as authority, and the whole app viewable without a login except chat and trading.

**Implementation skills**: `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Data model sketch**:
- Reuse (spec 0002): `chat_rooms` (one global plus one per market), `chat_messages` (`body` text, `is_deleted` and `deleted_by` soft delete), `moderation_actions` (admin actions log), `users` (`wallet_pubkey` for display, `handle` optional, `is_banned`).
- New, an additive migration owned by this feature: **`chat_reports`**: `id` BIGINT PK, `message_id` BIGINT FK `chat_messages`, `reporter_user_id` TEXT FK `users`, `reason` TEXT, `created_at`, `status` enum(`open`, `actioned`, `dismissed`) default `open`, `resolved_by` TEXT FK `users` NULL, `resolution_action_id` BIGINT FK `moderation_actions` NULL. UNIQUE `(message_id, reporter_user_id)` so one user cannot report the same message twice.
- Committed config, not a table: the for you ranker (candidate params, the weights, the caps) on a versioned committed config, so any ranked feed cites its version (the same pattern as the spec 0006 country instability config).
- Ephemeral in Redis, via spec 0012: a distinct presence registry per room keyed `presence:{room}` (member = connection id, value = wallet or handle, heartbeat TTL), separate from the spec 0012 viewer count registry; typing state per room and user (short TTL); the chat rate limiter counters keyed on the user id; and the for you feed's precomputed candidate cache per user.

**State transitions**:
- Message: `visible` → `hidden` (an admin sets `is_deleted`, terminal for display, the row is kept for audit).
- Report: `open` → `actioned` (an admin hid the message or banned the author, linked via `resolution_action_id`) or `dismissed`.

**For you ranker** (deliberately simple and expandable):
- Candidate generation, capped per source: markets the user holds (`positions`) or has traded (`trades`); markets whose category or region matches the user's held or traded ones; and trending or high impact markets (highest recent trade velocity or volume from the spec 0012 channels). A new user with no history cold starts on trending and global candidates only.
- Score: a weighted sum of recency (time decay), affinity (held or traded, or category or region match), impact (trade size or market volume), and velocity (recent trade rate). Weights, decay, and caps live in the versioned `FEED_CONFIG_VERSION` config.
- Filters: diversity (at most `FEED_MAX_PER_CATEGORY` per category and `FEED_MAX_PER_SOURCE` per source), dedup, and drop hidden or `is_banned` authored items, then cap at `FEED_MAX_ITEMS`.
- Recompute and push: on a relevant event (a trade, a new market, or a resolution touching a candidate) and on a periodic refresh, from the precomputed candidate cache, delivered over the `user:{id}:feed` state channel.
- This is a transparent weighted score, not a learned model; the learned path is a later expansion.

**API surface** (channels on the spec 0012 fan out, plus web API routes for the writes and history):
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| channel `chat:{room}` | WS (event) | subscribe | `message` and `message_hidden` events | authenticated (read and post) | 403 anonymous or banned |
| channel `presence:{room}` | WS (state) | subscribe | roster, typing | signed in | 403 anonymous |
| channel `feed:global` | WS (event) | subscribe | market event ticker | public | none |
| channel `user:{id}:feed` | WS (state) | subscribe | the ranked for you list | owner only | 403 not owner |
| `/api/chat/rooms/{room}/messages` | POST | `body:text` | message id | Privy | 401, 403 banned, 429 rate limited |
| `/api/chat/rooms/{room}/messages` | GET | `cursor` | page of messages (hidden excluded) | Privy (chat needs a login) | 401 |
| `/api/chat/messages/{id}/report` | POST | `reason:text` | report id | Privy | 401, 409 already reported |
| `/api/feed/for-you` | GET | `cursor` | ranked items plus config version | Privy | 401 |
| `/api/feed/global` | GET | `cursor` | market event items | public | none |

**Auth classes** (extending the spec 0012 gateway to three classes, not two):
- `public`: the market and map channels and the global ticker, open to anyone.
- `authenticated`: `chat:{room}` and `presence:{room}`, any signed in socket.
- `owner`: `user:{id}:feed` and the spec 0012 `user:{id}:*`, only the matching subject.
A token expiring mid socket refuses new `authenticated` and `owner` subscriptions and pauses open ones (as spec 0012 does for owner channels), while `public` channels keep flowing. This adds the `authenticated` class to spec 0012's public or owner rule; spec 0012 is updated to match.

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Show a message author | wallet address (shortened), or handle if set | `users.wallet_pubkey`, `users.handle` (spec 0002) |
| Resolve a market's room | the room id | `chat_rooms` where `type = market` and `market_id`, get or create on first open (spec 0002) |
| Presence roster | who is connected in a room | a distinct `presence:{room}` registry over authenticated `chat:{room}` subscribers, separate from the spec 0012 viewer count registry |
| Recompute the for you feed | when to push | on a relevant event (trade, new market, resolution touching a candidate) and a periodic refresh, from the precomputed candidate cache |
| Typing indicator | who is typing now | an ephemeral Redis key per room and user, short TTL, over WS |
| For you ranking inputs | affinity, impact, recency, velocity | held `positions` and `trades` plus their markets' categories and regions (spec 0002), the spec 0012 trade and lifecycle channels for impact and velocity, `created_at` for recency, scored by the versioned feed config |
| Global ticker events | new markets, resolutions, large trades | the spec 0012 trade and lifecycle channels plus new market events (specs 0008, 0009); "large" is `TICKER_LARGE_TRADE_MIN` or top N per window |
| Report a message | the report record | `chat_reports` (new) |
| Send time ban check | may this user post | `users.is_banned` (spec 0002) |
| Send time rate limit | is this user over the limit | a Redis counter, our own limiter (spec 0012 and the faucet) |
| Send time deny list | does the body hit the deny list | the committed word deny list config |
| Read chat authorization | is this socket allowed to read chat | the Privy authenticated session or socket (AC-2) |

**Key invariants**:
- The whole app is viewable anonymously; only chat (read and post) and trading require a login.
- The gateway has three auth classes: public (market, map, global ticker), authenticated (chat and presence, any signed in socket), and owner (`user:{id}:*`). Chat, presence, and the for you feed are not public; this adds the authenticated class to spec 0012's public or owner rule.
- Chat is off chain in Postgres; it is never a money or settlement input, and never on chain.
- A hidden (soft deleted) message is removed from every client live by an appended `message_hidden` event (not by dropping a delivered message, so spec 0012's never drop rule holds) and is excluded from history, while the row is retained for audit.
- Presence and the online roster are display only, never a money or pricing input, and expire with the spec 0012 heartbeat TTL.
- Every authorization decision (read, post, report, moderate) is server enforced.
- Admin is the moderation authority; a report is a flag, an action is an admin write to `moderation_actions`.
- The for you ranker is a transparent, versioned formula; any ranked feed cites the config version, and it is expandable without a schema rewrite.
- Identity displays as the wallet address; the handle is optional.

**Security model**:
- Anonymous: reads the public market and map channels (spec 0012) and the global ticker. Cannot read chat, presence, or the for you feed, and cannot trade.
- Signed in (Privy, external or embedded wallet): reads and posts chat, sees presence, gets the for you feed, and trades (per the other specs), unless `is_banned`.
- Admin (`users.is_admin`, spec 0002): moderates via feature 16, each action writing a `moderation_actions` row.
- The server enforces every rule; the client never decides. Chat `body` is untrusted user text, so a lightweight deny list plus the rate limit plus the report flow guard it; a real content filter is a pre mainnet follow up (consistent with specs 0008 and 0009). No personal data beyond the public wallet address; the handle is optional and user set.
- No compliance scope on devnet (play money); revisit for mainnet.

**Configuration required**:
- `CHAT_MAX_MSGS_PER_WINDOW` and the window length: the chat rate limit (AC-9).
- `CHAT_DENYLIST` (a committed word list reference): the lightweight send time deny list (AC-9).
- `CHAT_HISTORY_PAGE_SIZE`: the history page size (AC-4).
- `TYPING_TTL_SECS`: the typing indicator expiry (AC-5).
- `PRESENCE_ROSTER_MAX`: a cap on the roster size shown per room (AC-5).
- `FEED_CONFIG_VERSION` and the ranker weights and caps (committed config): the for you ranker (AC-8).
- `FEED_MAX_ITEMS`: the for you feed cap (AC-8).
- `FEED_MAX_PER_CATEGORY` and `FEED_MAX_PER_SOURCE`: the diversity caps on the for you feed (AC-8).
- `TICKER_LARGE_TRADE_MIN` (or a top N per window): the minimum trade size the global ticker shows, to keep it restrained (AC-7).
- Reuses the spec 0012 configuration (`REDIS_URL`, the WS limits, the trusted proxy header); no new realtime infrastructure.

**Critical test scenarios**:
- Happy path: two signed in users in a market room; one posts, the other sees it live and in history on reload, verifies **AC-3**, **AC-4**.
- Anonymous gate: a logged out visitor sees markets, the map, and the global ticker but not chat or presence, and is prompted to sign in to chat or trade, verifies **AC-2**, **AC-7**.
- Presence: opening a room shows the wallet addressed roster and a typing indicator that clears on stop, verifies **AC-5**, **AC-6**.
- For you: a user who holds a market sees related markets ranked above unrelated ones, and the feed respects the per category and per source caps and `FEED_MAX_ITEMS`, verifies **AC-8**.
- Cold start: a brand new user with no positions still gets a non empty feed from trending and global candidates, verifies **AC-8**.
- Send protection: a banned user is rejected, and a user over the rate limit is throttled with a clear error, verifies **AC-9**.
- Report then hide: a reported message enters the admin queue; an admin hide appends a `message_hidden` event that removes it live for everyone and excludes it from history, writing a `moderation_actions` row with `action = 'delete'`, verifies **AC-10**, **AC-11**.
- Auth enforcement: a tampered request to post while logged out, or to read chat anonymously, is refused server side, verifies **AC-12**.

## Build plan

Ordered as a Tracer Bullet: a thin end to end thread first (one room, post to live delivery, auth gated), then thicken each social surface.

1. Chat channels on the spec 0012 fan out plus the auth gate: an authenticated `chat:{room}` event channel, one room end to end (post via the web API, write `chat_messages`, publish, fan out delivery), anonymous refused, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-13**.
2. History read (cursor paginated, hidden excluded) plus snapshot on subscribe, satisfies **AC-4**.
3. Presence roster and typing on the spec 0012 registry, identity as the wallet address with an optional handle, satisfies **AC-5**, **AC-6**.
4. Send time protections: the rate limit, the `is_banned` check, and the deny list, all server enforced, satisfies **AC-9**, **AC-12**.
5. The report flow and the `chat_reports` migration into the admin queue, plus wiring an admin hide, delete, and ban to the soft delete and `moderation_actions` with live removal (the admin UI is feature 16), satisfies **AC-10**, **AC-11**.
6. The global activity ticker (public) from the spec 0012 market event channels, restrained UI, satisfies **AC-7**.
7. The for you feed: candidate generation, the versioned weighted ranker, diversity and dedup filters, and the `user:{id}:feed` channel, capped and clear, satisfies **AC-8**.
8. The extensibility seams (the message model and channels ready for reactions, mentions, media, a watchlist, and notifications), documented and stubbed, satisfies **AC-14**.

## Consequences

**Positive**:
- Social and sticky: chat, presence, and a personalized feed, all on the existing spec 0012 fan out, so no second realtime system.
- Anonymous browsing keeps the app open and discoverable while gating the interactive and money parts behind a login.
- Moderation is both reactive (report to an admin queue) and proactive (rate limit, ban check, deny list), with the admin as the authority.
- The feed is simple, transparent, and expandable, and the UI stays clear because the raw ticker and the ranked feed are separate restrained surfaces.

**Negative / tradeoffs**:
- Chat is user text with only a deny list, a rate limit, and a report flow in v1; a real content filter waits for mainnet, a conscious devnet acceptance like specs 0008 and 0009.
- A for you ranker, even a simple one, is a new surface to tune, and wrong weights make it feel arbitrary; the versioned config keeps it honest.
- Presence and typing add chatty ephemeral traffic, bounded by the spec 0012 backpressure.
- Chat needing a login to read adds a third auth class (authenticated) to spec 0012's public or owner rule; this spec defines it and spec 0012 is updated to match, and the two must stay in sync.

**Neutral**:
- Reactions, mentions, media, a watchlist, notifications, direct messages, topical rooms, and per creator moderation are all deliberately deferred as additive steps.
- The admin moderation UI and queue handling are feature 16 (spec 0015); this spec produces the reports, the soft delete and ban hooks, and the `moderation_actions` writes.
- The ranker weights live in versioned committed config, not a table.

## Follow-up

- [ ] The admin moderation UI and queue handling are feature 16 (spec 0015); this spec produces the `chat_reports`, the soft delete and ban hooks, and the `moderation_actions` writes it triggers.
- [ ] Add a real chat content moderation filter before mainnet (consistent with specs 0008 and 0009); devnet relies on the deny list, the rate limit, the report flow, and the admin brake.
- [ ] Spec 0012 is updated to add the authenticated auth class for chat and presence channels; keep the two specs in sync if the auth model changes again.
- [ ] `users.handle` stays optional as the future display name path; the wallet address is the v1 identity.
- [ ] Expansion path when wanted (all additive): reactions, `@mentions` with notifications, media attachments (needs storage, image moderation, and legal), a persistent watchlist, a persistent notification inbox, direct messages, topical rooms, and per creator moderation.
- [ ] Tune the for you ranker weights against real engagement; the engineer's reference for the general shape, if it is later grown toward a learned ranker, is the open source X algorithm (`xai-org/x-algorithm`).

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
