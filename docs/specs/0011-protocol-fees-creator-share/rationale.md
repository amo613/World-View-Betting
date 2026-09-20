# 0011. Protocol fees and creator revenue share, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The product needs a money model that funds itself and stays liquid, and it needs it wired in before mainnet so the switch is a value change, not a rebuild. Three things have to be paid for: the liquidity that backs every market (the LPs bear real risk as the counterparty, spec 0004), the people who create good markets, and the protocol itself. The trading fee is the single lever that funds all three.

Forces:
- **Sustainability.** The protocol and the LPs need revenue, or there is no incentive to provide liquidity and no way to run the platform.
- **Liquidity depth.** Markets are only good if they are deep. Letting users provide liquidity (not just the project) deepens markets and spreads the risk, and it is what the engineer chose to build now.
- **Incentive alignment.** Most of the fee should go to the LPs who take the counterparty risk (as in TikTok-Battle-Bet), a share to creators so people make markets, a share to the protocol.
- **Solvency.** Fee flows and LP deposits and withdrawals must never break spec 0004's vault solvency (the vault is the counterparty and must never go short; an LP cannot pull capital backing open exposure).
- **Reuse.** TikTok-Battle-Bet already has a fee vault, fee shares, LP deposit and withdraw, and creator earnings, cross tested. The dangerous money code should start from that.
- **Devnet zero.** Everything is built and tested at fee 0 on devnet, so mainnet is one config change.

The engineer's calls settle the open dimensions: a 1.5% total fee, split 70 LP / 15 creator / 15 protocol; taken inside the CPMM curve on both buy and sell; user provided liquidity built in full now (deposit and withdraw, earning fees); and fees kept on a void.

## Options considered

### Option 1: 1.5% in curve fee, 70/15/15 split, user LP via vault NAV shares

The fee rides inside the spec 0010 CPMM (a straddling spread) on buy and sell, splits three ways, LPs deposit and withdraw and earn through the vault NAV, the creator share is self trade excluded and AI markets send it to the protocol, fees are kept on a void.

**Pros**:
- Fits the CPMM (marginal price still sums to 1), funds LPs, creators, and the protocol, and deepens liquidity with user LP.
- Reuses TikTok-Battle-Bet's proven fee vault, shares, LP deposit and withdraw, and creator earnings.
- All at zero on devnet, so mainnet is a single switch.

**Cons**:
- Real on chain complexity (LP share accounting, NAV math, exact splitting) that must be solvency preserving and byte identical across Rust and TypeScript.

### Option 2: no user liquidity, project only, fee to protocol and creator

Keep the project as the sole LP; the fee funds only the protocol and creators.

**Pros**:
- Much simpler, no LP share accounting.

**Cons**:
- No incentive for anyone else to provide liquidity, so markets stay shallow and the project bears all the counterparty risk and capital cost; the engineer wants user LP now.

### Option 3: fee on top of the collateral, not in the curve

Charge the fee as an extra amount on top of the trade, outside the CPMM.

**Pros**:
- Simplest to compute and show, fully explicit.

**Cons**:
- Asymmetric and unusual for an AMM, and it does not fit the complete set CPMM cleanly; the engineer chose the in curve model that keeps prices summing to 1.

### Option 4: an order book with maker and taker fees

Move to a central limit order book with CEX style maker/taker fees.

**Pros**:
- Familiar fee model for CEX users.

**Cons**:
- Not our market model (spec 0010 is a CPMM), a huge rebuild, and order books were already deferred in spec 0010; out of scope.

## Rationale

Option 1 is the design because it satisfies every force with the proven money code. The in curve fee fits spec 0010's CPMM and keeps the marginal price summing to 1 (the fee is a spread, not a change to the probability), which Option 3 would muddy. The 70/15/15 split puts most of the fee with the LPs who carry the counterparty risk, exactly as TikTok-Battle-Bet does, while still paying creators and the protocol; Option 2's project only model leaves markets shallow and the risk undiversified, which the engineer rejected by choosing full user LP now. User liquidity via vault NAV shares is the standard, proven model (an LP's shares grow in value as fees raise the NAV, and they withdraw their share of the NAV), reusing TikTok's `deposit_lp`/`withdraw_lp`, so anyone can earn and markets deepen, with spec 0004's solvency invariant preserved (a withdraw cannot pull capital backing open exposure). The self trade exclusion on the creator share (and sending the AI and self trade share to the protocol) is the anti wash farming rule from spec 0009 AC-14, closing the obvious self dealing without extra machinery. Keeping fees on a void is simpler and consistent with spec 0004's cost basis being net of fees, and the fees are already distributed anyway. Option 4 is a different product. Building it all at zero on devnet makes the mainnet switch a value change, exactly the project's devnet first principle.

The cross check hardened the money math, and those fixes are load bearing. The in curve fee is pinned to the subtractive mechanic (a buy runs the curve on `c` minus the fee, a sell nets the fee from the solver's gross proceeds), byte identical to spec 0010 and reducing to it exactly at fee 0; "the marginal price sums to 1" is not the guarantee (it holds for any reserves), the pinned mechanic and rounding order are. The LP vault handles the three classic hazards: the first deposit (and the project seed, which must go through share minting) mints one to one and permanently locks a small dead shares amount, so no first depositor can inflate the share price and drain the seed; an impaired vault (NAV at or below zero after a house loss) recapitalizes at par rather than dividing by zero and bricking; a withdraw reverts rather than burn shares for less than they are worth, and pricing on the worst case NAV (`owned_liquidity_usd - open_exposure_usd`) means an LP cannot dodge a coming house loss by exiting just before settlement. Cost basis is recorded net of the fee, so a void refunds exactly and no already distributed fee leaks back out of the vault. The self trade exclusion keys on the beneficial owner behind a session key, not the signer, so the anti wash rule from spec 0009 cannot be bypassed. And the split validates that the LP plus creator shares are at most 10000, so the protocol remainder can never underflow.

## References

**Project sources** (verifiable):
- Your local `TikTok-Battle-Bet`: the `fee_vault`, `protocol_fee_share_bps` and `creator_fee_share_bps` split, `deposit_lp` and `withdraw_lp`, `credit_creators`, and the creator earnings vault, all reused here.
- [spec 0002](../0002-data-model/index.md): `markets.protocol_fee_bps`/`creator_fee_bps`, `fee_accrued`, `trades.protocol_fee`/`creator_fee`, `creator_earnings`, the `Creator` PDA.
- [spec 0004](../0004-core-betting-loop/index.md): the shared liquidity vault, `e_max`, the utilization cap, solvency, the seed liquidity, and `fee_bps` at 0.
- [spec 0010](../0010-trading-pricing-positions/index.md): the CPMM buy and sell curve the fee is taken inside, and the marginal price summing to 1.
- [spec 0008](../0008-llm-market-factory/index.md), [spec 0009](../0009-community-markets-templates/index.md): which markets are AI (no creator share) versus human (creator share), and the wash farming concern (0009 AC-14).

**Practices and standards**:
- In curve AMM fees (a maker spread), as in Gnosis and Polymarket AMMs, so the probability still sums to 1.
- Liquidity provider shares valued through the vault NAV (the Uniswap style deposit and withdraw model).
- Pull based creator and protocol payout (claim when you want, idempotent).
- Self trade exclusion to stop fee farming of a self dealt market.
- Wire the fee path in early at zero, so the mainnet switch is a value change, not a rebuild.
