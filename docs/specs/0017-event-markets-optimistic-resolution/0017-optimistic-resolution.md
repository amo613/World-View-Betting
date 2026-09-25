# 0017 child: optimistic resolution

## Summary

Our agent proposes the result of every `optimistic` market with an evidence hash, also signed by the oracle key, and a bond from the program reserve. For two hours, anyone holding at least 1 tUSDC at stake in the market can dispute it with an equal bond. Without a dispute the market finalizes by itself. With a dispute the admin decides, and after 72 hours without a decision the market voids. Everything that moves money happens on chain; the engine only halts, proposes, cranks and mirrors.

## State machine

- **Market**: Open → Suspended (early halt or early proposal) or Closed (past `trading_closes_at`) → Resolved (finalize or decision) or Void (decision, expiry, cancel, grace).
- **Reopening**: after an early proposal is overturned or rejected before trading close, Suspended → Open (only through the decision or the admin), and the next round may propose.
- **Proposal**: `in_challenge` → `finalized` (window passed, no dispute) · `in_challenge` → `disputed` → `finalized` (upheld), `overturned`, `rejected` (premature) or `voided` (admin void or expiry).

## Program instructions

| Instruction | Signer | Checks | Effect |
|---|---|---|---|
| `propose_outcome(round, outcome, observed_value, evidence_hash, is_early, attestation)` | keeper authority or admin, plus an Ed25519 attestation by `Config.oracle_pubkey` over `GEVPROP1` \|\| program \|\| market \|\| round \|\| outcome \|\| observed value \|\| evidence hash | market is `optimistic`; not Resolved or Void; `proposal_live` is false; `round = proposal_round`; `is_early` false needs `now >= resolve_at`; `is_early` true needs `now < resolve_at` | fixes `bond = max(Config.proposal_bond, Config.bond_pot_bps * P)`, draws it from the `seed_reserve` into `["bond_escrow", market]`, creates `Proposal`, sets `challenge_ends_at = now + Config.challenge_window_secs`, sets `proposal_live`, increments `proposal_round`; an early proposal suspends the market in the same instruction |
| `dispute_proposal(reason_hash)` | position owner (main wallet; a session key is rejected) | the owner's `Position` in this market has at least 1 tUSDC remaining cost basis; proposal `in_challenge`; `now < challenge_ends_at` | moves `Proposal.bond` from the owner into escrow; proposal `disputed` |
| `finalize_proposal()` | anyone | `in_challenge` and `now >= challenge_ends_at` | market resolves to the proposed outcome (spec 0018 AC-7); proposer bond back to the reserve; `proposal_live` cleared |
| `decide_dispute(decision, outcome)` | admin | `disputed` | `upheld`: proposal outcome final. `overturned`: the admin's outcome final. `rejected`: no outcome yet; before `trading_closes_at` the market reopens, else it waits Closed for a new round at `resolve_at`. `void`: market voids with reason 3. `proposal_live` cleared; bond payouts below |
| `expire_dispute()` | anyone | `disputed` and `now >= disputed_at + Config.dispute_timeout_secs` | market voids with reason 7; both bonds returned; `proposal_live` cleared |

**Bond payouts**:
- **`upheld`:** the proposer gets its bond back plus half of the disputer's bond, and the reserve gets the other half. With the keeper proposing from the reserve, both parts land in the reserve.
- **`overturned` or `rejected`:** the disputer gets their bond back plus half of the proposer's bond, and the reserve gets the other half.
- **`void` or expiry:** both bonds return in full.
- Floor rounding throughout; any dust goes to the reserve.

**Guards**:
- The attested `resolve` rejects `optimistic` markets, and the optimistic instructions reject `direct` markets.
- `void_market` accepts reason 6 (`event_cancelled`) from the keeper.
- `force_void` (spec 0007) and the keeper's `void_market` are rejected while `proposal_live`; finalize and expiry keep such a market alive.
- An admin takedown voids with reason 3 and returns any live bonds in the same instruction.
- Only the admin (or a decision) reopens trading; the keeper can only halt.

## Engine agent loop

The keeper sweep (spec 0007 AC-8) drives it:
1. **Halt**: every early detection first suspends the market (`hold_kind = early_halt`, spec 0018 AC-6).
2. **Propose**: an `optimistic` market past `resolve_at` plus its kind's hold, without a live proposal, gets an agent run. An early detection that is final proposes early, right after the halt.
3. **Early check**: new data for an open `by_date` market triggers an early check at the adapter's cadence (the adapters child). Examples are a poll of the post mirror, the presidential actions feed, a storm advisory, a stars poll, or a hint.
4. **Crank**: finalize proposals past their window; expire disputes past their timeout.
5. **Hints**: pending hints get checked within `HINT_CHECK_SECS` (300).

**Data kinds**:
1. The adapter reads the source and the counting code computes the value.
2. The partition maps it to an outcome.
3. The evidence rows are written and hashed into a bundle.
4. The engine's oracle key signs `GEVPROP1`, and the keeper proposes.

Transcript kinds follow the source order, fallback and stability rules of the kinds child, and escalate when the sources give different outcomes.

**Free form**:
1. Search runs through SearXNG (Parallel as reserve), together with the user hints.
2. Pages are fetched and extracted, and their event dates validated.
3. `AGENT_MODEL` returns strict JSON (`verdict`, `outcome_index`, `evidence_ids`, `reasoning`).
4. Code checks that at least one cited item is dated inside the window and that the outcome index is valid, and only then proposes. Otherwise the verdict is `not_yet` or `no_evidence`.

An early proposal that a user hint triggered also needs a supporting item the agent found itself on a different `registrable_domain`; without one the market is escalated. Evidence text is untrusted input (spec 0008 AC-12), and the model's answer is only a candidate. When `AGENT_COST_BUDGET_DAILY` is used up, free form markets go to the escalation queue.

**Holds before proposing** (data completeness):

| Kind | Proposes |
|---|---|
| `truth_posts` | window end plus 20 minutes (mirror lag) |
| `mention_count` | once a stable transcript exists (Factbase, or the fallback), checked every 15 minutes |
| `executive_orders` | a No at the deadline plus 24 hours (late postings) |
| `vote_result` | with the vote record |
| `poll_threshold` | at publication |
| `sports_result` | at final status |
| `econ_release` | release time plus 15 minutes |
| `hazard` | at the advisory time |
| `attention` | daily views the next day; "first observed" counts at once |
| `free_form` | 1 hour after the deadline, unless its rules say otherwise |

**Grace and failures**:
- The spec 0007 grace (`RESOLUTION_GRACE_SECS`, 24 hours) starts when the kind's hold ends.
- Transient errors (a source down, a model error) follow the spec 0007 backoff.
- At half the grace the market enters the escalation queue; after the grace it voids (`void_non_resolvable`).
- **Startup check:** the engine refuses to start when `Config.force_void_timeout_secs` is not larger than the longest hold plus the grace, the challenge window and the dispute timeout.
- **Records:** every run writes `agent_runs`; every chain event is mirrored into `market_proposals` and `market_disputes`.

## User hints

- **Endpoint:** `POST /api/markets/[id]/hints` with `{ url }`.
  - It needs a signed in user, with the limits of AC-6, and accepts only `http` or `https`.
  - The engine fetcher refuses private and loopback hosts (SSRF guard).
  - It returns 202 with the evidence id. The row is `origin = user_hint`, `review_status = pending`, with the submitter's wallet.
- **Check:** the engine fetches, extracts and date checks the link, stores its `registrable_domain`, and the agent evaluates the market again (`check_hint`).
- **Outcome:** a proven early outcome proposes early, but only with the independent corroboration above. Otherwise the hint becomes `checked` or `rejected`, with a note the user can see.

## Status in the app

- **Market panel**: a resolution block with a status chip, the proposed outcome and observed value, and a countdown to the end of the challenge.
- **Evidence list**: title, host, date, and a link to our stored excerpt.
- **Dispute button**: shown only to holders with at least 1 tUSDC at stake. It opens a confirm with the bond amount and signs with the main wallet.
- **After a decision**: the result and what happened to the bonds.
- **Portfolio**: the same statuses per position.
- **Live updates**: the engine pushes proposal events over the existing WebSocket.

## Admin console (spec 0015)

- **Dispute queue**:
  - Shows the proposal, dispute reason, stored evidence copies, and the agent run (prompt, response, counts).
  - Actions: uphold, overturn (choose the outcome), reject (premature) or void. Each signs `decide_dispute` and is logged in `moderation_actions`.
  - An open dispute raises an alarm at 24 hours and again at 48 hours (`market_disputes.alarm_level`), well before the 72 hour expiry.
- **Escalation queue**: sources disagree, no evidence at half grace, a hint without corroboration, or the daily budget used up. The admin can propose (as signer of `propose_outcome`, with the engine's oracle attestation) or void.
- **Takedown**: the existing admin suspend and void, which return live bonds.
- **Reserve**: a warning when the reserve cannot cover the pending bonds (spec 0018 AC-3).

## Security

- **Proposals need two keys**: the keeper or the admin, plus the oracle attestation, as a direct resolve does. The bonds come from the program reserve.
- **Before mainnet**: a separate agent key with its own bond account (listed under Follow-up in the index).
- **Disputes**: only holders with at least 1 tUSDC at stake, main wallet only. The bond is at least 1 % of the pot, so a large market cannot be disputed cheaply.
- **Admin**: the single arbiter on devnet, with every decision logged and alarms before expiry.
- **Hints and free form markets**: signed in and rate limited, with the SSRF guard, the independent corroboration rule and the AI approval.

## Rationale (short)

The engineer wants the AI to resolve and users to contribute links and disputes, with only position holders allowed to dispute. On chain escrow keeps every bond trustless. Admin arbitration is the simplest final authority for devnet. The 2 hour window matches Polymarket's documented challenge period. The cross check led to the rest:
- the second key, because a proposal otherwise needed only the engine's hot key;
- the stake floor and the pot scaled bond, against griefing a missing admin;
- the void guard, because `force_void` could strike mid dispute;
- the `rejected` decision, for premature early proposals.
