# 0018 rationale: parimutuel pool markets

## Context

Every market today trades against a CPMM whose counterparty is a shared LP vault. The vault covers the gap between the one dollar a winning share pays and the money the market took in, up to `e_max` per market (400 tUSDC at depth 1,000). That design needs two sides of a marketplace at once: LPs who fund the vault and traders who bet. The engineer called this the chicken and egg problem: a startup cannot serve both, and cannot put thousands per market into a vault either.

The engineer's hard constraints (2026-09-24): a position is always sellable; a market must work from its first trade, with almost no trades and no resting orders at the start; there must be no vault; and there is no budget to seed markets with real depth. Prices must still move normally with trades.

The same period added event markets and optimistic resolution (spec 0017), which multiplies the number of markets, so any per market capital requirement multiplies too.

## Options considered

### Option 1: Order book like Polymarket
Traders match each other; a yes buy and a no buy mint a fully backed pair, a yes sell and a no sell merge one back to cash (basis: Polymarket CTF Exchange docs).
**Pros**: zero platform risk; fixed one dollar payout; trading can continue until resolution.
**Cons**: a trade needs a resting counterparty; Polymarket and Kalshi pay makers daily rewards and fee rebates to keep books filled (basis: Polymarket liquidity rewards and fee docs; Kalshi liquidity incentive program). With few users the book is empty, which breaks "always sellable" and "start from zero".

### Option 2: Fixed payout AMM with a bounded budget per market (LMSR or our CPMM)
A market maker always quotes; its worst case loss is bounded by a funded budget (LMSR: `b ln n`), as in Gnosis' LMSR market maker on conditional tokens (basis: `MarketMaker.sol`, `LMSRMarketMaker.sol`).
**Pros**: always sellable; fixed payout; familiar prices.
**Cons**: someone must fund the budget per market, and depth costs budget: LMSR with `b = 50` risks 34.7 tUSDC per market and still moves from 0.50 to 0.73 on a 50 share buy (own simulation). The no free lunch results say a market maker that always quotes must accept a bounded loss (basis: Chen and Pennock 2007; Abernethy, Chen, Wortman Vaughan). This violates "no money per market".

### Option 3: Liquidity sensitive LMSR (LS-LMSR)
LMSR with `b(q) = alpha * sum q_i`; worst case loss `C(q0)` can be made arbitrarily small; prices sum to at most `1 + alpha n log n` (basis: Othman, Pennock, Reeves, Sandholm, verified in the paper text).
**Pros**: tiny seed; depth grows with volume; may even profit.
**Cons**: the paper itself warns that a small seed makes the market "arbitrarily sensitive to small bets in its initial stage". Own simulation: with `alpha` 0.03 and a 10/10 seed, a 10 share buy moves the price to 1.000; even a 100/100 seed moves it to 0.844, and the vig is about 4 %. Unusable for a platform whose markets start small.

### Option 4: Dynamic parimutuel pool (chosen)
All money sits in one pool per market; the share ratio cost function `C(q) = sqrt(sum q_i^2)` prices buys and sells; winners split the pool (payout per share `C(q_f) / q_f_i`); the market maker loses at most `C(q0)`, and `q0` "may be arbitrarily small" (basis: Chen, Pennock, Kasturi, restating Pennock 2004, verified in the paper text).
**Pros**: no counterparty needed, so it works from the first trade; always sellable back to the pool; no vault and no LPs; platform risk bounded by a small seed; `n` outcomes natively.
**Cons**: the payout per share floats until resolution; small pools swing; a one sided pool pays stakes back; trading must halt once the outcome is known; the Tech Buzz Game's first price function (money ratio) was not arbitrage free and was exploited, the share ratio form fixed it (basis: same paper).

### Option 5: LP pool per market (FPMM style)
Depositors fund each market's AMM and earn its fees.
**Pros**: no platform money; users can earn fees.
**Cons**: prediction market LPs lose by construction: Omen's own FAQ warns "could result in near total loss" with an 80 % loss example, and Paradigm writes LPs are "essentially guaranteed to lose all of their value once the prediction market expires" (basis: Omen FAQ, Paradigm pm-AMM). It also brings back the two sided marketplace problem.

## Rationale

The constraints decide it. With a fixed one dollar payout, a yes buyer with nobody on the other side needs someone to fund the other part of the dollar: a waiting trader (option 1), a vault or budget (options 2, 3, 5). The engineer ruled all of those out, so the payout cannot be fixed. Option 4 is the one design where the traders are each other's liquidity: the losers' money is the winners' money, the pool never owes more than it holds, and the only platform money is a start share that the engineer accepted (10 shares per outcome, at most 4.14 tUSDC loss on yes/no).

Two engineer rules sharpen it: the seed never profits from wrong bets (it gets back at most its cost), and on void the seed buffers refunds only up to its normal worst case loss. Both keep the platform's position simple: it earns fees, never bets against users, and its risk per market is fixed in advance.

The cost is the halt requirement: any pool must stop trading once the outcome is known, otherwise losers sell back to the pool at the winners' expense. The engineer confirmed the halt rules and asked that they be tested honestly (AC-6, AC-14). Spec 0017's agent, which detects outcomes early, is what makes the halt practical.

## Evidence

**Own simulations (2026-09-24)**, with shares paying 1 tUSDC each if right:

| Mechanism | Max loss per market | Price after buying 10 (start 0.50) | after 100 |
|---|---|---|---|
| LS-LMSR alpha 0.03, seed 10/10 | 10.4 | 1.000 | 1.000 |
| LS-LMSR alpha 0.03, seed 100/100 | 104.2 | 0.844 | 1.000 |
| LMSR b = 50 | 34.7 | 0.550 | 0.881 |
| LMSR b = 100 | 69.3 | 0.525 | 0.731 |
| CPMM depth 1,000 (the vault design) | up to 400 (`e_max`) | 0.505 | 0.548 |

**Pool (DPM) walk through**, start share 10 per outcome, yes/no:

| Start share | Start money | Max loss | Chance of yes after a first 10 tUSDC bet on yes |
|---|---|---|---|
| 1 | 1.41 | 0.41 | 99 % |
| 10 | 14.14 | 4.14 | 83 % |
| 50 | 70.71 | 20.71 | 62 % |

A near zero start (0.014 tUSDC) run: Anna 10 on yes, Ben 10 on no, Carla 5 on yes gives a pool of 25.01; on yes Anna gets 13.87 and Carla 11.13, on no Ben gets 25.00; the payouts equal the pool exactly. A void after a profitable early sell (start 10): Carla gets 18.45 of 20 from users' money alone, 20.00 with the start share as buffer.

## Cross check (2026-09-24)

An independent Opus pass read both specs. Every finding was verified before acting; the engineer decided each one:

- **Dust bet windfall:** under the first payout rule, a 0.01 tUSDC bet on a dead side took about 1,000 tUSDC, because the seed's capped share went to the only user winner, while the panel had promised 89.45 (verified by simulation). Fix, chosen by the engineer: winners get exactly the formula payout, and the seed's excess goes back to all users pro rata to stake.
- **Allowance ran dry:** the SPL delegate allowance on the treasury shrank with every seed and bond and never refilled. Fix: a program owned `seed_reserve` that the draws come from and the returns flow back into, refilled automatically from the platform fee share up to a target, so the engineer does nothing after the first funding.
- **Sell underflow:** with `q = (3, 50)`, selling one base unit computed a gross of -1 (verified). Fix: the gross is floored at 0, plus pinned rounding, a minimum trade and size checks before squaring.
- **Unenforceable invariant:** the global solvency check needed a counter (`total_booked`).
- **Chart conflict:** price ticks contradicted spec 0016 AC-4; the chart comes from `trades.prices_after`.
- **Claims and closing:** the formulas, the zero divisor case, the open position counter and the closing order were made explicit, and `settle_seed` was folded into finalization.
- **Two kinds of halt:** early halts resolve normally, only admin holds pause the ladder, and only the admin reopens trading.

## References

**Project sources**:
- Spec 0004 (trading core and attestation), 0010 (CPMM and partition), 0011 (fees and creator rule), 0016 (vault fee model and sessions), 0017 (event markets, halts, bonds).
- `programs/market/src/instructions/user.rs` (`buy`, `sell`, fee split), `programs/market/src/utils/vault.rs` (exposure accounting being removed).

**Practices & standards**:
- Cost function market makers and bounded loss; the no free lunch tradeoff between liquidity and worst case loss.
- Parimutuel (totalisator) betting.
- Round in the pool's favor; assert solvency invariants on chain.

**Links** (verified in this session):
- [Chen, Pennock, Kasturi: An Empirical Study of Dynamic Pari-mutuel Markets](https://yiling.seas.harvard.edu/files/2025/01/buzzgame_analysis.pdf)
- [Othman, Pennock, Reeves, Sandholm: A Practical Liquidity-Sensitive Automated Market Maker](https://www.eecs.harvard.edu/cs286r/courses/fall12/papers/OPRS10.pdf)
- [Chen and Pennock: A Utility Framework for Bounded-Loss Market Makers](https://arxiv.org/pdf/1206.5252)
- [Polymarket CTF Exchange overview](https://github.com/Polymarket/ctf-exchange/blob/main/docs/Overview.md)
- [Polymarket liquidity rewards](https://docs.polymarket.com/programs/liquidity-rewards)
- [Polymarket trading fees](https://help.polymarket.com/en/articles/13364478-trading-fees)
- [Polymarket resolution](https://docs.polymarket.com/concepts/resolution)
- [Manifold FAQ](https://docs.manifold.markets/faq)
- [Omen FAQ](https://dxdocs.eth.limo/docs/Products/omen/faq/)
- [Paradigm: pm-AMM](https://www.paradigm.xyz/2024/11/pm-amm)
- [Gnosis MarketMaker.sol](https://raw.githubusercontent.com/gnosis/conditional-tokens-market-makers/master/contracts/MarketMaker.sol)
- [Gnosis LMSRMarketMaker.sol](https://raw.githubusercontent.com/gnosis/conditional-tokens-market-makers/master/contracts/LMSRMarketMaker.sol)
- [The Defiant: Drift rebrands to Velocity DEX after the April 2026 exploit](https://thedefiant.io/news/defi/drift-protocol-rebrands-to-velocity-dex-ahead-of-relaunch)
