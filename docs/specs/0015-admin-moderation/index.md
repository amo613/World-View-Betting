# 0015. Admin and moderation

**Date**: 2026-09-20
**Status**: In Progress

## Summary

This is the human in the loop for the small share of things that are not automatic. Almost everything runs on its own (the factory auto publishes, markets auto resolve, failures auto void and refund), so the admin only handles the roughly 1 to 3 percent that need judgment: a bad market to suspend or void, a reported chat message or market, a flagged resolution to adjudicate. It is a gated admin console that reuses the admin instructions and moderation hooks the earlier specs already left here, with one audit trail (`moderation_actions`) behind every action. It is deliberately lean: a single flat admin role, no new abuse kill switches, and a single admin is enough for devnet.

## Requirements

**User stories**:
- As the platform owner, I want to find and stop a bad market, and act on reported chat and markets, so an automated system still has a human brake.
- As an admin, I want every action I take recorded, so the platform has an audit trail.
- As a user, I want to report a bad market, so a human can look at it.

**Acceptance criteria** (the contract):
- **AC-1**: An admin console in `apps/web` is reachable only by a `users.is_admin` user (server enforced on every admin API, never client gated), and every admin action writes a `moderation_actions` row (spec 0002) with an actor, a target, an action, a required reason, and a `detail` field. Recording every action means extending the spec 0002 `action` and `target_type` enums and adding `detail` (see the data model); this is the audit spine.
- **AC-2**: The seed admin is the platform wallet in `SOLANA_ADMIN_PUBKEY` (the same authority the programs already use), and its `is_admin` is re asserted at login so it can never be permanently locked out; an existing admin can promote or demote another user's `is_admin`, audited as `grant_admin` or `revoke_admin`, but the last remaining admin cannot be demoted. Admin is platform control, not tied to owning a market or a chat, and it is a single flat role (no tiers).
- **AC-3**: An admin can find a market (search and filter by status, source, and flag) and suspend it or unsuspend it, or void it (which runs the spec 0007 refund path). Suspend and unsuspend flip an on chain market status that buy and sell read (specs 0004 and 0010 reject trading on a suspended market), which needs a new admin authority program instruction this spec owns (`suspend_market` and `unsuspend_market`), because no earlier spec defined one. Suspend and unsuspend are reversible; void is the terminal admin action (there is no admin "close" of a live market, which would strand funds, void refunds instead). Each writes a `moderation_actions` row.
- **AC-4**: The console surfaces the items that need human judgment (the roughly 1 to 3 percent that are not automatic): flagged and held resolutions (spec 0007) to approve or void, reported chat messages (`chat_reports`, spec 0013), and reported markets (`market_reports`, new), each actionable from the queue. The factory drafts and generation runs (spec 0008) are shown read only for monitoring, not to approve or reject: spec 0008 publishes automatically and rejects invalid drafts deterministically, so the admin does not gate drafts, its brake is on live markets (suspend or void).
- **AC-5**: A signed in user reports a market; the report persists (a new `market_reports` table, symmetric to `chat_reports`) into the same admin queue. A report is a flag, distinct from an admin action, and one user cannot report the same market twice.
- **AC-6**: From the chat report queue an admin hides a message (soft delete plus the `message_hidden` tombstone, spec 0013) and bans or unbans a user (`users.is_banned`, spec 0002), each audited. A ban is a soft off chain block: the app refuses a banned user's post, market create, faucet, and trade build (`/api/tx/build`); on chain trading is trustless (the user is their own fee payer), so a ban is not enforced on chain (a determined banned user could still submit directly), an accepted devnet limit and a mainnet consideration. An unban restores them.
- **AC-7**: An admin manages the community `market_templates` and region catalogs (spec 0009) as admin only create, edit, and remove, each change audited.
- **AC-8**: An admin withdraws the protocol treasury with `withdraw_protocol` (spec 0011), which pays the `Config` treasury account; on devnet that account is set at `init_config` (spec 0004) to the admin wallet (`SOLANA_ADMIN_PUBKEY`), so the treasury flows to the admin, and changing the beneficiary is an `update_config` change. The admin also sets the fee and share config with `update_config` (the mainnet switch) and rotates the oracle key, which is also an `update_config` call (the oracle pubkey lives in the config, specs 0007 and 0011), not a separate instruction. These are the money actions, each behind a required reason, a confirm step, and the audit log.
- **AC-9**: Every destructive or money action requires a reason and a confirm step and is audited; reversible actions (suspend, ban) can be undone, void is terminal, and a finalized resolution is never undone (spec 0007 terminal resolve). A single admin is enough for devnet; two person or multisig approval for the money actions is a mainnet follow up.
- **AC-10**: Abuse control in v1 is the ban plus the existing per feature limiters (the faucet in spec 0004, chat in spec 0013, community creates in spec 0009); there is no factory pause, global halt, or wallet blocklist in v1 (deferred).
- **AC-11**: All admin authority is enforced in the engine and web API against `users.is_admin` (and, for the program actions, the on chain admin authority), never the client; a non admin request to any admin endpoint is refused, and a tampered request cannot moderate, withdraw, or promote.
- **AC-12**: The console shows the `moderation_actions` history (filterable by actor, target, and action), so every admin action is reviewable after the fact.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: a gated admin console that reuses the on chain admin instructions and the moderation hooks the earlier specs left here, with one `moderation_actions` audit trail, a single flat `is_admin` role seeded from `SOLANA_ADMIN_PUBKEY`, a new `market_reports` flag path, and no new abuse kill switches, centered on the small share of disputes and edge cases a human resolves.

**Implementation skills**: `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Data model sketch**:
- Reuse (spec 0002): `users` (`is_admin`, `is_banned`), `moderation_actions` (the audit spine, actor, target, action, reason). This feature extends `moderation_actions` (one owned migration) so every action can be recorded: `action` gains `unsuspend`, `unban`, `grant_admin`, `revoke_admin`, `withdraw_treasury`, `update_config`, `rotate_oracle`, `template_change`, and `region_change`; `target_type` gains `template`, `region`, `config`, and `treasury`; and a `detail` JSONB column holds parameters (an amount, a config diff, an old and new pubkey). All additive.
- Reuse: the `suspended` market status (specs 0004, 0010) that buy and sell reject; the spec 0007 void and refund and the flagged and held resolution state; the spec 0008 `market_drafts` and `market_generation_runs` (read only monitoring); the spec 0009 `market_templates` and region catalogs; the spec 0011 `Config` (fee, shares, treasury account, oracle pubkey), `withdraw_protocol`, and `update_config`; the spec 0013 `chat_reports` and the chat hide and ban hooks.
- New on chain (a small program change this spec owns): a `suspend_market` and `unsuspend_market` admin authority instruction that flips the market status buy and sell already read, since no earlier spec defined the setter. On devnet the `Config` treasury account is set at `init_config` (spec 0004) to the admin wallet, so `withdraw_protocol` pays the admin.
- New, an additive migration owned by this feature: **`market_reports`**: `id` BIGINT PK, `market_id` BIGINT FK `markets`, `reporter_user_id` TEXT FK `users`, `reason` TEXT, `created_at`, `status` enum(`open`, `actioned`, `dismissed`) default `open`, `resolved_by` TEXT FK `users` NULL, `resolution_action_id` BIGINT FK `moderation_actions` NULL. UNIQUE `(market_id, reporter_user_id)` so one user cannot report the same market twice (symmetric to `chat_reports`). A report is accepted only on a non terminal market (not resolved, voided, or closed), where the admin still has a valid action.

**State transitions**:
- `market_reports`: `open` → `actioned` (an admin suspended or voided, linked via `resolution_action_id`) or `dismissed`.
- Market (admin driven only; the full lifecycle is specs 0004 and 0007): `active` ⇄ `suspended` (suspend and unsuspend, reversible, via the new instruction), and `active` or `suspended` → `voided` (terminal, the spec 0007 refund). There is no admin close of a live market.

**API surface** (every `/api/admin/*` route requires `is_admin`; the report route is any signed in user):
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/admin/markets` | GET | `status`, `source`, `flag`, `q` | a filtered market list | admin | 403 |
| `/api/admin/markets/{id}/suspend` `/unsuspend` `/void` | POST | `reason` | new state | admin | 403, 409 bad state |
| `/api/admin/queues/{resolutions\|drafts\|chat-reports\|market-reports}` | GET | `cursor` | the queue | admin | 403 |
| `/api/admin/resolutions/{id}/{approve\|void}` | POST | `reason` | outcome | admin | 403 |
| `/api/admin/factory` | GET | `cursor` | drafts and generation runs (read only monitoring, spec 0008) | admin | 403 |
| `/api/admin/messages/{id}/hide` | POST | `reason` | hidden (tombstone) | admin | 403 |
| `/api/admin/users/{id}/{ban\|unban\|grant-admin\|revoke-admin}` | POST | `reason` | new flag | admin | 403 |
| `/api/admin/templates` `/regions` | POST/PATCH/DELETE | the catalog row | the change | admin | 403, 422 |
| `/api/admin/treasury` | GET/POST | `amount` | balance / withdraw to the admin wallet | admin | 403 |
| `/api/admin/config` | POST | fee and share fields | the update (mainnet switch) | admin | 403, 422 |
| `/api/admin/oracle-key` | POST | the new pubkey | rotated (dispatches `update_config`) | admin | 403 |
| `/api/admin/audit` | GET | `actor`, `target`, `action`, `cursor` | the `moderation_actions` view | admin | 403 |
| `/api/markets/{id}/report` | POST | `reason` | report id | Privy (signed in) | 401, 409 already reported or market terminal |

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Admin gate | is this user an admin | `users.is_admin`, server checked (AC-1); the seed is `SOLANA_ADMIN_PUBKEY` |
| Suspend, unsuspend, void a market | the new market state | suspend and unsuspend via the new `suspend_market`/`unsuspend_market` instruction (this spec); void via the spec 0007 path; all under the admin authority, mirrored |
| Void refund | the refunds | the spec 0007 void and refund path |
| Flagged and held resolutions | the queue items | the spec 0007 flagged and held resolution state |
| Factory drafts and runs | read only monitoring | `market_drafts` and `market_generation_runs` (spec 0008); the admin does not gate drafts |
| Chat report queue | the reported messages | `chat_reports` (spec 0013) |
| Market report queue | the reported markets | `market_reports` (new) |
| Hide a message, ban a user | the moderation effect | the spec 0013 hide and tombstone; `users.is_banned` (spec 0002), enforced as a soft off chain block at post, create, faucet, and `/api/tx/build` |
| Templates and regions | the catalog change | the spec 0009 `market_templates` and region catalogs |
| Treasury withdraw | the payout | `withdraw_protocol` (spec 0011) pays the `Config` treasury account, set to the admin wallet at `init_config` (spec 0004) on devnet |
| Config and oracle rotation | the config change | `update_config` (spec 0011); the oracle key rotation is also an `update_config` call (the pubkey lives in the config), not a separate instruction |
| Promote or demote an admin | the flag change | `users.is_admin`, audited as `grant_admin` or `revoke_admin` |
| Every action's reason | the audit reason | a required input, written to `moderation_actions.reason` |

**Key invariants**:
- Admin is a single flat platform role; the seed is `SOLANA_ADMIN_PUBKEY`, re asserted at login so it cannot be locked out; only an admin can promote another, the last admin cannot be demoted, and every change is audited.
- Every admin action writes a `moderation_actions` row with a required reason; the log is append only by convention on devnet (no row level security yet, a follow up), and reviewable.
- All admin authority is server enforced (`is_admin` plus, for program actions, the on chain authority), never client gated. The engine holds the single on chain admin key and signs program actions for any `is_admin` user, so the database `is_admin` flag effectively commands that key (including the treasury), the flat role trust model.
- The admin does not gate publishing or resolution; it is the human in the loop for the roughly 1 to 3 percent of disputes and edge cases, the rest is automatic.
- A report is a user flag, distinct from an admin action; brigading floods the queue but cannot by itself hide or void anything, the admin is the authority.
- Reversible actions (suspend, ban) can be undone; void is terminal, and a finalized resolution is never undone (spec 0007 terminal resolve). There is no admin close of a live market (it would strand funds); void refunds instead.
- The treasury and protocol share is withdrawn to the `Config` treasury account, set to the admin wallet at `init_config` on devnet; changing the beneficiary is an `update_config` change.
- There are no new abuse kill switches in v1; the ban plus the existing per feature limiters are the tools. A ban is a soft off chain block (post, create, faucet, trade build); on chain trading is trustless, so a ban is not enforced on chain, an accepted devnet limit.

**Security model**:
- The admin gate is `users.is_admin`, server enforced on every admin API. The engine holds the single on chain admin key (`SOLANA_ADMIN_SECRET_KEY`, only in the engine environment per spec 0001, never in the repo) and signs the program actions on behalf of any `is_admin` user once the web API has checked the flag; so write access to the `is_admin` flag is, in effect, control of the on chain admin key and the treasury. This is the accepted flat role trust model for a single admin devnet.
- `moderation_actions` is append only by convention on devnet; row level security or an append only trigger is a follow up (a flat admin with database access could otherwise rewrite it).
- The money actions (treasury, config, oracle) require a reason, a confirm step, and the audit log; a single admin is enough for devnet, and two person or multisig approval is a mainnet follow up (real money then).
- Reports come from signed in, not banned users; the admin adjudicates. A ban's real effect is losing the app surface (posting, creating, the faucet, and trade building); on chain trading cannot be stopped by it (trustless), so on chain ban enforcement is a mainnet consideration.
- `moderation_actions` is append only, so the audit trail cannot be quietly rewritten; admin promotion is audited.
- No compliance scope on devnet; a real content filter and KYC are mainnet follow ups (spec 0008).

**Configuration required**:
- `SOLANA_ADMIN_PUBKEY` and `SOLANA_ADMIN_SECRET_KEY` (already exist): the seed admin identity and the on chain admin authority; the secret lives only in the engine environment. On devnet the `Config` treasury account is set to `SOLANA_ADMIN_PUBKEY` at `init_config` (spec 0004), so the treasury flows to the admin.
- No new abuse kill switch configuration (there are none in v1). Reuses the spec 0011 fee and share config and the spec 0001 oracle key config.

**Critical test scenarios**:
- Gate: a non admin request to any `/api/admin` endpoint is refused server side, verifies **AC-1**, **AC-11**.
- Suspend and void: an admin suspends a bad market so buy and sell reject it on chain (via the new `suspend_market`), unsuspends it, and voids another (the spec 0007 refund runs), each writing a `moderation_actions` row, verifies **AC-3**.
- Dispute queue: a flagged resolution (a spec 0007 hold) is approved or voided from the queue, verifies **AC-4**.
- Report a market: a user reports a non terminal market, it enters the queue, a second report by the same user is rejected, and a report on a resolved or voided market is rejected, verifies **AC-5**.
- Chat moderation: an admin hides a reported message (tombstone) and bans the author, who is then refused posting, creating, the faucet, and trade building by the app, verifies **AC-6**.
- Treasury: an admin withdraws the treasury to the admin wallet with a reason, audited, verifies **AC-8**.
- Promotion: an admin promotes another user (audited as `grant_admin`), a non admin cannot, and demoting the last admin is refused, verifies **AC-2**, **AC-11**.
- Audit log: every action above appears in the `moderation_actions` view, verifies **AC-12**.

## Build plan

Ordered as a Tracer Bullet: the gated, audited action spine first (one lifecycle action end to end), then thicken the queues and the money actions.

1. The `moderation_actions` migration (the extended enums plus `detail`) and the new `suspend_market` and `unsuspend_market` program instruction; the gated admin console shell, server enforced `is_admin`, the engine signing model, and the audit write on every action, with the market browser and suspend and unsuspend end to end (buy and sell reject a suspended market on chain), satisfies **AC-1**, **AC-3**, **AC-11**, **AC-12**.
2. Void (calling the spec 0007 refund path) plus the flagged and held resolution queue (approve or void), satisfies **AC-3**, **AC-4**.
3. The report flows: the user market report (the `market_reports` migration, rejected on a terminal market) plus the chat and market report queues, and the read only factory drafts and runs monitoring, satisfies **AC-5**, **AC-4**.
4. Chat moderation actions (hide plus ban and unban, the ban a soft off chain block at post, create, faucet, and trade build) and content curation (templates and regions, spec 0009), satisfies **AC-6**, **AC-7**.
5. The money actions: treasury withdraw to the admin wallet, `update_config` (the mainnet switch), and oracle rotation, each with a reason, a confirm step, and the audit log, satisfies **AC-8**, **AC-9**.
6. Admin promotion (`grant_admin` and `revoke_admin`) seeded from `SOLANA_ADMIN_PUBKEY` (re asserted at login), with the last admin demote guard, satisfies **AC-2**.
7. Confirm the no new kill switches posture (ban plus the existing limiters) and the audit log view filters, satisfies **AC-10**, **AC-12**.

## Consequences

**Positive**:
- One audited authority for the small share of edge cases and disputes, reusing every on chain admin instruction, moderation hook, and schema the earlier specs already left here, so it is mostly console and queues.
- Lean by design (a flat role, no kill switches, a single admin), which matches the "it is not that deep" framing and the fact that the system is automatic.
- The new market report flow closes the "reported markets" gap the scope named.
- One append only audit trail makes every admin action reviewable.

**Negative / tradeoffs**:
- A flat `is_admin` means any admin can drain the treasury and flip the mainnet switch; accepted for a single admin devnet, but a real risk at mainnet, flagged for least privilege and multisig then.
- This feature is not purely a console: it adds a `suspend_market` and `unsuspend_market` program instruction, because no earlier spec defined the setter for the on chain suspended status.
- The database `is_admin` flag commands the single on chain admin key (the engine signs for any admin), so `is_admin` write access equals treasury control; a consequence of the flat role, flagged for mainnet.
- A ban is only a soft off chain block; a determined banned user can still submit trades on chain, since trading is trustless; on chain enforcement is a mainnet consideration.
- No multisig on the money actions, so on mainnet a single compromised admin key is dangerous; a mainnet follow up.
- No kill switches means a factory or abuse storm is handled by ban, the per feature limiters, and voiding markets one by one; accepted because disputes are rare and the system is automatic.
- Chat and market text still have no real content filter (a spec 0008 mainnet follow up); v1 leans on reports plus the admin brake.

**Neutral**:
- Tiered roles, multisig, kill switches, a wallet blocklist, `map_features` editing (spec 0005), and a formal appeals flow are all deferred.
- Admin promotion is audited via the two additive `moderation_actions.action` values.
- The treasury beneficiary is the admin wallet on devnet; changing it is a smart contract change.

## Follow-up

- [ ] Mainnet hardening: least privilege roles and two person or multisig approval for the money actions (treasury, config, oracle), since mainnet is real money; the treasury beneficiary is the admin wallet on devnet (the `Config` treasury account) and changing it is an `update_config` change.
- [ ] Make `moderation_actions` truly append only (a trigger or row level security) before mainnet; on devnet it is append only by convention and a flat admin with database access could rewrite it.
- [ ] On chain ban enforcement is a mainnet consideration; on devnet a ban is a soft off chain block that on chain trading can bypass.
- [ ] Spec 0001's follow up (hold a non resolvable factory draft for admin review) is superseded by spec 0008: the admin does not gate drafts, invalid drafts are auto rejected, and the drafts view is read only monitoring.
- [ ] A real content moderation filter before mainnet (from spec 0008); devnet relies on the deny list, the report flow, and the admin brake.
- [ ] Kill switches (a factory pause, a global halt) and a wallet blocklist are deferred; ban plus the per feature limiters are the v1 tools.
- [ ] A formal user appeals flow beyond a report is deferred; the admin adjudicates flags and holds.
- [ ] The `moderation_actions.action` and `target_type` enums plus a `detail` column are extended by this feature (additive); keep them in step with spec 0002.

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
