# 0013. Chat and social layer, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The product is a live map full of markets, and the wish behind it is a chat app inside it: betting should be social and sticky, with rooms, live activity, and a sense of who else is around. The question is how to add that without building a second realtime system or a heavy social platform, and without breaking the money and moderation rules already set.

Forces:
- **Reuse the realtime layer.** Spec 0012 already built a WebSocket fan out with a snapshot then delta protocol, backpressure, connection limits, an own limiter, and horizontal scale, and it explicitly handed "who is online per room" to this feature. Chat, presence, and the feed should be new channels on that fan out, not a new system.
- **Reuse the schema.** Spec 0002 already defines `chat_rooms` (one global room plus one per market), `chat_messages` (with a soft delete), `moderation_actions`, and a `users` row carrying `wallet_pubkey`, an optional `handle`, and `is_banned`. This feature should fill in behavior, adding only what the schema lacks.
- **Open to browse, gated to act.** The engineer's rule: the whole app is viewable without a login (markets, map, prices, the global ticker), and only chat (reading and posting) and trading require a signed in user. Chat is not even visible while logged out.
- **Social but not deep, and the UI stays clear.** The engineer wants a personalized "for you" feed in the general shape of a recommendation algorithm (they pointed to the open source X algorithm), but far shallower, and expandable later. The events themselves are already busy, so the feed must stay restrained and uncluttered.
- **Text first, expandable.** v1 is plain text chat, but the model must extend to reactions, mentions, and media later without a rewrite.
- **Moderation without a bottleneck.** Messages must be moderatable, but the admin panel is feature 16. This feature needs a report flow into an admin queue plus proactive send time protections, with the admin as the authority.
- **Identity is the wallet.** Users appear by their wallet address, from any provider (Phantom, Solflare, or a Privy embedded wallet, all via Privy); a handle is an optional profile field for later.

## Options considered

### Option 1: new channels on the spec 0012 fan out, reusing the spec 0002 schema, text only with an additive path, a simple versioned "for you" ranker, reactive plus proactive moderation

Chat, presence, and both feeds ride the spec 0012 fan out; the spec 0002 tables are reused and only `chat_reports` is added; v1 is text only but additive ready; the for you feed is a light, transparent, versioned weighted score; moderation is a report queue plus send time protections with the admin as authority; the app is viewable anonymously except chat and trading.

**Pros**:
- Almost no new infrastructure: the realtime layer, the schema, and the chat UI shell (spec 0003) already exist, so this is channels plus one small table plus a simple ranker.
- Honors every engineer call (text only but expandable, wallet identity, anonymous browsing, a shallow expandable feed, reactive reporting).
- Keeps the money and moderation rules intact: chat is off chain and never a settlement input, and the admin stays the authority.

**Cons**:
- Chat text is unmoderated by content in v1 beyond a deny list, so it leans on the report flow and the admin brake until a real filter lands.
- Even a simple ranker is a new surface to tune.

### Option 2: a third party chat and feed service

Use a hosted chat and activity feed SDK (for example a managed chat or feed product) for rooms, presence, reactions, moderation, and ranking.

**Pros**:
- Fast, batteries included: reactions, moderation tools, and feeds out of the box.

**Cons**:
- A paid external dependency that conflicts with the project's own infrastructure and cost free stance (an own limiter over Arcjet, an own realtime layer in spec 0012), puts social data with a vendor, and duplicates the fan out we already built.

### Option 3: a full social platform now

Ship direct messages, follows, profiles, reactions, media, and a learned feed ranker in v1.

**Pros**:
- Maximally social from day one.

**Cons**:
- Huge scope, and it needs schema the spec 0002 model does not carry; media brings storage, image moderation, and legal; a learned ranker is heavy. Premature for devnet and against the engineer's "keep it clear, not so deep".

### Option 4: minimal text chat only

Text chat in the rooms, no feed, no presence.

**Pros**:
- The least to build.

**Cons**:
- Misses the "see live activity" goal and the social, sticky aim, and drops the presence that spec 0012 explicitly handed here.

## Rationale

Option 1 is the design because it reuses the realtime layer, the schema, and the UI shell the project already has, so the social layer is a set of channels, one small additive table, and a simple ranker, not a new system. It honors the engineer's decisions directly: text only but structured for additive reactions, mentions, and media; identity as the wallet address with an optional handle; the whole app browsable without a login while chat and trading require one; a "for you" feed in the general candidate generation then ranking then filtering shape of the X algorithm the engineer pointed to, but deliberately shallow, transparent, versioned, and UI restrained; and reactive reporting into an admin queue with the admin as the authority. Option 2 conflicts with the own infrastructure and cost free stance and duplicates spec 0012; Option 3 is premature scope and schema the model does not carry; Option 4 misses the live activity and social goals and drops the presence handoff. The one deliberate divergence from spec 0012 is the auth rule: chat, presence, and the personalized feed require an authenticated socket to read, unlike the public market and map channels, because the engineer wants chat itself hidden from logged out visitors. Keeping the feed simple and the ticker separate answers the "do not overload the UI" force, and leaving reactions, mentions, media, direct messages, and a learned ranker as additive steps keeps v1 shippable while the schema and channels stay open for them.

## References

**Project sources** (verifiable):
- [spec 0012](../0012-realtime-scale-hardening/index.md): the WebSocket fan out, the snapshot then delta protocol, backpressure, the own limiter, horizontal scale, and the viewer registry that presence extends; it handed "who is online per room" to this feature.
- [spec 0002](../0002-data-model/index.md): `chat_rooms` (one global plus one per market), `chat_messages` (soft delete), `moderation_actions`, and `users` (`wallet_pubkey`, optional `handle`, `is_banned`).
- [spec 0003](../0003-design-system-map-ui/index.md): the docked chat panel tenant and the news ticker shell this feature fills.
- [spec 0001](../0001-stack-and-architecture/index.md): Privy wallet auth (external and embedded wallets), the `apps/web` chat surface, and the `apps/engine` service.
- [spec 0008](../0008-llm-market-factory/index.md) and [spec 0009](../0009-community-markets-templates/index.md): the admin brake as the moderation authority, the `is_banned` enforcement pattern, and the "content filter before mainnet" acceptance this feature matches; new market events feed the ticker.
- [spec 0004](../0004-core-betting-loop/index.md) and [spec 0007](../0007-resolution-refunds-failure-safety/index.md): trades and resolutions, the market events the ticker and the feed rank.

**Practices and standards**:
- Reuse over reinvention: one realtime layer and one schema shared across features.
- Server enforced authorization, so the client never decides who may read, post, or moderate.
- Own rate limiting for a public write path, consistent with the faucet and spec 0012.
- Soft delete with an audit trail for moderation, never a hard delete.
- A transparent, versioned ranking formula (candidate generation, then a light score, then diversity and dedup filters), the general shape of the engineer's reference, the open source X algorithm (`xai-org/x-algorithm`), kept deliberately shallow and expandable.
- Tombstone events for moderated content on an append only channel, so a hide removes a message live without violating the never drop rule.
