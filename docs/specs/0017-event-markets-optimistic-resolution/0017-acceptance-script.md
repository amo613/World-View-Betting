# 0017 child: acceptance script

## Summary

The feature counts as done only when three checks pass and the engineer has clicked through: a live probe of every source, offline tests on frozen fixtures, and a devnet run over every resolution and pool path with the UI's own numbers. The script prints a PASS or FAIL table and never marks anything done on its own.

## Part 1: source probes

`engine probe` (a subcommand reusing the real adapters) calls every source in [0017-source-adapters.md](0017-source-adapters.md) once, parses the answer, computes the value the keeper would compute, and cross checks where a second source exists:

| Cross check | What must agree |
|---|---|
| Flights | adsb.lol, adsb.fi and OpenSky: median plus spread, spread at most 10 % |
| Transcripts | Factbase against YouTube captions on the latest speech: same outcome for a fixed word list |
| Votes | House Clerk roll call against Congress.gov `house-vote`, same result |
| Economy | BLS against FRED on the latest CPI value |
| Search | SearXNG: Google responsive, at least 5 results for a fixed query |
| Parallel, DIP, UCDP | only when their keys are set |

The probe reads the rate limit headers (Congress.gov, GitHub, OpenSky) and stays inside every documented limit: one call per source, OpenSky one credit, UCDP one page.

## Part 2: offline fixtures

Saved responses live in `tests/fixtures/<adapter>/`, and every parser runs against them in the normal test suites. Required fixtures:
- **The UN speech of 2026-09-22**: the Factbase page, the singjupost page, and the RSBN YouTube captions (video `2MjiYpFSCMA`, json3). The word counts must be identical on all three: peace 10, war 10, iran 15, russia 5, china 1, nobel 0, biden 0, "united nations" 5, energy 2, migration 2.
- **Transcript fallback and stability**: no speech only upload leads to Factbase alone after 6 hours; a changed hash between two fetches blocks counting.
- **Date validation**: the UCSB page of the 2025 speech must be rejected as evidence for a 2026 market.
- **Page chrome**: counting the whole page must differ; counting the extracted text must match the transcript.
- **Truth Social**: a feed snapshot with a repost and a reply; the reply must not count.
- **Pool math** (spec 0018): the shared vectors (program, Rust, TypeScript agree to the base unit), the sell floor at `q = (3, 50)`, and the dust bet case (0.01 on the dead side gets the formula payout of about 89.45, not 1,000).
- **Flight median**: three answers give the median; two give their mean rounded down.
- **UCDP**: a saved monthly page parses into map points with every card field; a newer release replaces the rows of the months it covers; the brief aggregation (deaths by type, trend, top conflicts) matches a hand count.

## Part 3: devnet run

`scripts/e2e.ts` is extended. For the run `update_config` sets short windows (`challenge_window_secs` 120, `dispute_timeout_secs` 300, a grace of 600, a `force_void_timeout_secs` larger than their sum) and restores them afterwards. Markets live 5 to 10 minutes. The deterministic paths use the existing `mock` feed adapter; one real kind (`truth_posts`) runs live. Every step asserts the chain state, the database mirror rows and the numbers the UI endpoints return. Payouts must match to the base unit.

1. **Pool basics** (spec 0018): open with the seed from the reserve; three wallets buy and sell; the chance and the "payout if it ended now" equal the UI numbers; a direct resolve; all claims; the paid total plus the seed due equals the pot.
2. **Seed cap and dust bet**: every user bets the loser, and users get their stakes back; a dust bet on the dead side gets exactly its formula payout, and the seed excess goes to all users pro rata.
3. **Void buffer**: a profitable early sell, then a void; refunds are full while the buffer lasts, pro rata beyond it, and the seed keeps `s`.
4. **Reserve**: seeds and bonds draw from it; returns and the fee share refill it up to the target, then go to the treasury; a draft is held when it is short.
5. **Optimistic, undisputed**: halt, propose with the oracle co signature, the window passes, finalize, claims.
6. **Two keys**: a proposal without the oracle attestation is rejected; the keeper cannot reopen a halted market.
7. **Disputed**: upheld, overturned and rejected, each with the exact bond split; on a large pot the bond is 1 % of it.
8. **Early proposal**: trading halts (buy and sell rejected); a rejection before close reopens trading; a later round proposes.
9. **Dispute timeout**: void with reason 7, both bonds back; `force_void` is rejected while the proposal is live; the alarms appear at the scaled 24 and 48 hour marks.
10. **Scheduled event**: trading closed 5 minutes before the start; a start moved earlier halts at once; a cancellation halts and voids with reason 6; `resolve_no` is refused on a three outcome market.
11. **Poll**: the publication halts trading at once, then the proposal follows.
12. **No proposal**: the grace, counted from the end of the hold, passes and the market voids as non resolvable.
13. **Disputes that must fail**: a wallet with less than 1 tUSDC at stake, and a session key signature, are rejected.
14. **Live `truth_posts`**: poll, count (faster near the threshold), halt, propose with evidence.
15. **Free form**: create with a question and an end date, rules come back, the AI approval passes, publish, and the agent proposes with at least one in window evidence item. A second draft about an already decided event is rejected with its reason.
16. **Hint**: a submitted link is fetched and checked, and the note is visible; a hint alone (no independent source) escalates instead of proposing early.
17. **Attention**: a "first observed" threshold proposes early and stays final after the count drops.
18. **Flights**: a median resolution from the three sources, and the mean of two with one source mocked down.

## Part 4: the engineer's click through

The engineer clicks one market per path in the web app: pool buy and sell, an undisputed resolution, a dispute, a free form creation (approved and rejected), a hint. The spec is done only after this and a green run of Parts 1 to 3.

## Rationale (short)

The engineer's standing rule (memory: E2E proof and token discipline) is that done means a devnet script with the UI's own numbers passes and the engineer has clicked it. The engineer also asked that the pool halts and payouts be tested "correctly and honestly", so every halt, every payout rule and every cross check fix has its own step.
