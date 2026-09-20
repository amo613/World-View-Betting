# 0015. Admin and moderation, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The whole system is built to run without a human: the factory auto publishes, markets auto resolve from data, and anything that cannot resolve auto voids and refunds (spec 0007). So the admin is not a control center for daily operations; it is the human in the loop for the small share of things that need judgment, the disputes and edge cases, which the engineer put at roughly 1 to 3 percent of activity. Almost every earlier spec deliberately deferred its human action to here: the market suspend and void brake (specs 0004, 0007, 0008), the flagged and held resolution review (spec 0007), the held or non resolvable drafts (spec 0008), the template and region curation (spec 0009), the treasury withdraw and the mainnet fee switch (spec 0011), the oracle key rotation (spec 0001), and the chat report queue with hide and ban (spec 0013). The audit trail already exists (`moderation_actions`, spec 0002). This spec is the console that ties all of that together, plus the one missing piece the scope names, acting on reported markets.

Forces:
- **Reuse, do not reinvent.** The on chain admin instructions and the moderation schema already exist; this feature should provide the console and the queues that call them, not new money code.
- **One audit trail.** Every admin action must be recorded, or an authority with no trail is a liability. `moderation_actions` is that spine.
- **Lean, matching how rare it is.** The engineer chose a single flat `is_admin` role, no new abuse kill switches, and a single admin for devnet, because the work is edge cases, not volume, and it is "not that deep" on devnet with play money.
- **The admin is platform control.** The admin identity is the platform wallet (`SOLANA_ADMIN_PUBKEY`, which already runs the programs); it is about who controls the whole platform, not about owning a market or a chat. An admin can promote another.
- **Reported markets need a home.** The scope says act on reported chat or markets; chat reports exist (spec 0013), but markets have no report path yet, so this feature adds one, symmetric to `chat_reports`.
- **Devnet now, mainnet later.** The treasury and protocol share flows to the admin wallet, and a single admin with an audit log is enough now; real money on mainnet will want least privilege and multisig, which is flagged.

## Options considered

### Option 1: a gated console reusing the existing admin instructions and moderation hooks, one audit trail, a flat role, a new market report path, no new kill switches

Provide the `is_admin` gated console and the dispute and edge case queues; every action calls an instruction or hook that already exists and writes a `moderation_actions` row; add `market_reports`; keep a single flat role seeded from `SOLANA_ADMIN_PUBKEY`; add no new abuse kill switches.

**Pros**:
- Almost entirely reuse: the on chain instructions, the moderation schema, and the per feature limiters already exist, so this is console, queues, and one small table.
- One audit trail behind every action.
- Lean, matching the rarity of the work and the engineer's choices.

**Cons**:
- A flat role means any admin can take the money actions; a real risk at mainnet, accepted for a single admin devnet and flagged.
- No kill switches, so an abuse storm is handled case by case, which is fine only because the system is automatic and disputes are rare.

### Option 2: tiered roles and multisig money actions now

Split admin into a moderator tier and a super admin tier, and require two approvals or a multisig for the treasury, config, and oracle actions.

**Pros**:
- Least privilege and a strong guard on the money actions from day one.

**Cons**:
- More schema and flow for a single admin devnet with play money; the engineer chose flat and single admin, and this is the right hardening for mainnet, not now.

### Option 3: a heavy control center with kill switches and a blocklist

Add pause switches (factory, creation, a global halt), a wallet blocklist, and broad operational controls.

**Pros**:
- Maximum operational control in a crisis.

**Cons**:
- Against the "it is not that deep" framing; the system is automatic and the per feature limiters plus ban already exist, so these are speculative machinery for a devnet, deferred.

## Rationale

Option 1 is the design because the admin work is edge cases and disputes, not volume, so the console should be a lean, audited authority that reuses what already exists rather than a heavy control center. Every action it offers already has an on chain instruction (suspend, void, `withdraw_protocol`, `update_config`, oracle rotation) or a moderation hook (hide, ban, templates, regions, the report queues), so this feature is the console, the dispute and edge case queues, one audit trail, and one small new table (`market_reports`) for the reported markets the scope names. The flat `is_admin` role seeded from `SOLANA_ADMIN_PUBKEY` matches the engineer's decision and the reality that admin is platform control tied to the platform wallet, with an audited promotion path so the owner can add others. Keeping the money actions behind a reason, a confirm, and the audit log, with the treasury flowing to the admin wallet, is enough for a single admin devnet with play money, and the real hardening (least privilege, multisig) is correctly a mainnet follow up rather than premature machinery now. Option 2 is the right mainnet posture but too much for devnet and against the flat choice; Option 3 is speculative operational tooling the automatic system and the existing limiters do not need yet. The one genuinely new capability, a market report flow symmetric to `chat_reports`, closes the scope's "reported markets" gap while keeping a report a flag and the admin the authority, so brigading can only fill the queue, never act on its own.

The cross check surfaced that this console is not purely a console. Two on chain gaps had to be closed: no earlier spec defined an instruction to set the `suspended` market status that buy and sell already reject, so this spec owns a small `suspend_market` and `unsuspend_market` admin instruction; and an admin close of a live market would strand funds, so the terminal admin action is void (which refunds through spec 0007), not close. The audit spine also needed widening: `moderation_actions` gains the enum values and a `detail` field for the actions it did not cover (unsuspend, unban, the money actions, template and region changes), or the audit would be incomplete. The signing model is now explicit: the engine holds the single on chain admin key and signs for any `is_admin` user, so the database flag commands the key, which is the flat role's real cost. A ban is honestly a soft off chain block, since on chain trading is trustless. And the drafts queue is read only monitoring, not an approve gate, to stay consistent with spec 0008's automatic publishing; spec 0001's older "hold a draft for admin review" note is superseded by that.

## References

**Project sources** (verifiable):
- [spec 0002](../0002-data-model/index.md): `users.is_admin` and `is_banned`, and `moderation_actions`, the audit spine this feature writes on every action.
- [spec 0004](../0004-core-betting-loop/index.md): the `suspended` market state, `init_config`, and the admin and keeper authority.
- [spec 0007](../0007-resolution-refunds-failure-safety/index.md): admin void and the refund path, and the flagged and held resolution review this console adjudicates.
- [spec 0008](../0008-llm-market-factory/index.md): the admin as the emergency brake (not a publish gate), the held or non resolvable drafts, and the generation runs and read endpoints.
- [spec 0009](../0009-community-markets-templates/index.md): the admin only `market_templates` and region catalogs, each change audited.
- [spec 0011](../0011-protocol-fees-creator-share/index.md): `withdraw_protocol` (the treasury, to the admin wallet) and `update_config` (the mainnet fee switch).
- [spec 0013](../0013-chat-social-layer/index.md): `chat_reports`, the chat hide and the `message_hidden` tombstone, and the ban, with the admin as the authority.
- [spec 0001](../0001-stack-and-architecture/index.md): the admin updatable on chain config (oracle key rotation), Privy auth, `apps/web` and `apps/engine`, and the `SOLANA_ADMIN_PUBKEY` and `SOLANA_ADMIN_SECRET_KEY` authority.

**Practices and standards**:
- One append only audit trail behind every privileged action.
- Server enforced authorization, so the client never decides admin authority.
- Reuse over reinvention: a console over existing instructions and hooks, not new money code.
- A report is a flag, not an action, so mass reporting cannot moderate by itself.
- Least privilege and multisig for money actions as a mainnet hardening, deferred from a single admin devnet.
- A destructive action needs a real instruction and a defined effect on funds; an admin action that neither resolves nor refunds must not exist.
- Audit completeness: every privileged action needs an enum value or a detail field, or the trail has holes.
