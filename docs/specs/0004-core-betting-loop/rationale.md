# 0004. Core betting loop, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The core betting loop is the walking skeleton. Its job is to prove that the whole architecture connects, wallet, program, engine, oracle, and interface, with one real market on devnet, before any breadth is built. It carries four forces at once. Speed: it must be the thinnest thread that still works end to end, so the risk that the layers do not connect is retired first. Extensibility: the product is meant to cover everything that happens in the world, so the loop must generalize, conflict is only the first domain, and crypto, stocks, energy, commodities, trade routes, and more must slot in later without a rewrite. Money correctness: buying, selling, resolving, and refunding must be exact and safe. Pure data resolution: the market must settle from free data with no paid oracle and no model judgment, which the user has been firm about.

Two facts anchor the choices. The user already has a working Solana prediction market in TikTok-Battle-Bet, with a sellable parimutuel pot, per side cost basis, a refund ladder, and session keys, so the loop should reuse those patterns rather than invent. And the user was explicit that the first market is GDELT conflict events but the design must not bake in conflict anywhere load bearing.

## Options considered

### Option 1: A domain agnostic market with a parimutuel pot, a signed data attestation, and a feed adapter interface

The program verifies a signed observation and pays out, knowing nothing about the domain. The engine holds a feed adapter interface, with GDELT as the first adapter. Pricing is a sellable parimutuel pot from TikTok-Battle-Bet.

**Pros**:
- Generalizes to every future domain as a new adapter plus a binding, no program or schema change.
- Reuses proven patterns, so the riskiest money code starts from known good ground.
- Simple enough to prove the pipe fast.

**Cons**:
- The pot with a pool ratio price is simpler than a real market maker, deferred to spec 0010.

### Option 2: Build the conflict market first, generalize later

Hard code the first market around GDELT and refactor to general when the second domain arrives.

**Pros**:
- Slightly faster to the very first market.

**Cons**:
- Bakes GDELT assumptions into the program or schema, and generalizing later means rewriting the exact code that handles money, which is the costly and risky path the user explicitly rejected.

### Option 3: Full market maker and multi domain from day one

Ship the LMSR curve and several domains immediately.

**Pros**:
- Most realistic first release.

**Cons**:
- Far too much for a walking skeleton, and it risks not proving the pipe quickly, which defeats Tracer Bullet.

## Rationale

Option 1 satisfies all four forces. Keeping the program and schema domain agnostic is the direct answer to the user's requirement that everything comes later: a new domain is an adapter plus a binding, so the market grows without touching money code. Reusing the TikTok-Battle-Bet pot, sellable positions, refund ladder, and session keys means the dangerous parts start proven, and the parimutuel pot is simple enough to build the thread fast, with the fuller market maker deferred to spec 0010 where it belongs. Resolution through a signed attestation verified on chain keeps settlement pure data and free, with no model in the path, exactly as required. Option 2 is rejected because generalizing money code after the fact is the expensive rewrite the user warned against, and Option 3 is rejected because it is too heavy to prove the pipe quickly.

The first adapter is GDELT rather than a simpler price feed because the user chose the conflict domain to lead, and a richer first binding proves the general adapter shape more convincingly than a plain number would. In tests the interface is proven first with a mock adapter, but the v1 loop and the final presentation run the real GDELT conflict adapter with real data, never a mock.

On the sell model, the choice is a trade driven constant product market maker (CPMM), reused byte for byte from TikTok-Battle-Bet. A naive parimutuel sell at the pool ratio was rejected because the pool ratio is a probability, not a redemption value, so it lets a trader extract risk free profit and leaves the winners short. A cost basis exit, returning only your own stake, is solvent but has no profit or loss, which the user rejected: a prediction market must let you sell at the current price with a gain or a loss, as Polymarket does. The CPMM gives exactly that, and it is solvent because one shared liquidity vault is the counterparty and backstops every market, with worst case exposure reserved when a market opens and drawn on for a profitable early sell or a settle shortfall. This is TikTok-Battle-Bet's proven, cross tested mechanism, so the riskiest money code starts from working ground rather than new invention. The one deliberate difference is that TikTok-Battle-Bet re anchors the price to a live model from the battle score, which world events do not have, so our price is purely trade driven and the only time influence is the depth that decays toward resolution.

## References

**Project sources** (verifiable):
- [spec 0001](../0001-stack-and-architecture/index.md): the pull oracle, the keeper and multi lane RPC, the user as fee payer, and the devnet first plan.
- [spec 0002](../0002-data-model/index.md): the markets, outcomes, positions, trades, resolutions, refunds, and claims the loop mirrors, and the domain agnostic binding.
- [spec 0003](../0003-design-system-map-ui/index.md): the market view, buy and sell ticket, and portfolio shell.
- Your local `TikTok-Battle-Bet`: the sellable parimutuel pot, per side cost basis, `void_market` refund, permissionless claim crank, session keys, and the TestUSDC faucet and vault shape.

**Practices and standards**:
- Tracer Bullet: prove the whole pipe with one narrow real thread.
- Parimutuel pot pricing for a simple correct first market.
- A signed data attestation verified on chain as the oracle, pure data, no model.
- The adapter pattern so a new domain is configuration plus one adapter, not a rewrite.
- Idempotent mirroring and claim, at finalized commitment.

**Links** (web verified):
- [GDELT Project](https://gdeltproject.org/)
- [GDELT DOC 2.0 API](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/)
- [Anchor framework docs](https://www.anchor-lang.com/docs)
- [Privy embedded wallets](https://docs.privy.io/wallets/overview/embedded)
- [Solana developer docs](https://solana.com/docs)
