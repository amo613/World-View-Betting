# 0008. LLM market factory, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The product is a world map full of markets on real events, so it needs a lot of markets, refreshed constantly, without a person writing each one. The factory is how supply scales. Its forces:
- **Pure data resolution.** Every market must resolve purely from a free feed (specs 0006, 0007). A model may author a market but must never resolve it or pick a winner. So the factory's whole job is to turn real data into a well formed, data bound question, never to judge an outcome.
- **Automatic, no human bottleneck.** Because a generated market is anchored to a real feed, a threshold and a resolve time, and can be proven resolvable by code, it does not need a human to approve it before it goes live. A per market approval queue would throttle supply for no safety gain. The safety must come from deterministic checks, not a reviewer.
- **Safe automatic publishing.** With no human in the path, the checks are the only thing standing between the model and an on chain market, so they must be strict and fail closed: a real binding, outcomes that partition the space (spec 0007), and a dry run that actually settles into one outcome (spec 0006).
- **Cost.** The model runs often and at scale, so it must be cheap and swappable, and the run must stay inside a cost budget.
- **Reuse.** OpenRouter is already the chosen factory model host (spec 0001), `market_drafts` already exists (spec 0002), the partition validator and resolvability come from spec 0007, and `open_market` and `is_ai` come from spec 0004. The factory wires these together, it does not invent them.

Two product facts anchor the design: AI markets pay the protocol fee but no creator share (spec 0002 AC-6, spec 0011), unlike the human authored community markets (feature 10); and the admin (feature 16) is an emergency brake that suspends or voids a bad live market, not a gate every market passes through.

## Options considered

### Option 1: data seeded model drafting, deterministic validation and dry run, automatic publish, admin as an after the fact brake

Seed ideas from real feeds, draft with a cheap swappable model into a strict schema, validate and dry run and dedup with deterministic code, and auto publish the ones that pass as AI markets. An admin only suspends or voids a bad live market later.

**Pros**:
- Supply scales with no human bottleneck, and every published market is provably data bound and resolvable.
- The model only authors, so pure data resolution is never touched by a model opinion.
- Reuses the existing OpenRouter, drafts table, partition validator, dry run and publish path.

**Cons**:
- The deterministic validator and the dry run carry the full safety weight; they must be strict and well tested, and a weak model still produces a high reject rate.

### Option 2: an admin approval queue for every draft

Every draft waits for an admin to approve before it publishes.

**Pros**:
- Maximum human control over what goes live.

**Cons**:
- A human bottleneck that does not scale to constant, high volume supply, and it adds no real safety over a deterministic resolvability check for a market that is already data bound; the engineer wants automatic publishing, with the human as a brake, not a gate.

### Option 3: free form model invention with no data seeding

Let the model invent markets from scratch, then try to bind them.

**Pros**:
- More creative variety.

**Cons**:
- Ungrounded questions bind poorly or not at all, produce many unresolvable markets, and would make automatic publishing unsafe; it fights the pure data requirement.

### Option 4: the model also resolves or auto approves on its own confidence

Let the model settle or greenlight markets it is confident about.

**Pros**:
- Less code, fewer deterministic checks.

**Cons**:
- A model in the resolution or safety path breaks the hard pure data rule; resolution and the publish gate must be deterministic, never a model's opinion. Rejected outright.

## Rationale

Option 1 is the design because it makes automatic publishing safe by construction, not by a human. A draft only publishes if it is data bound (a real feed and metric), partition valid (spec 0007), currently probeable (the spec 0006 read path returns a well formed value now, proving the source is reachable and mappable), not already decided (the undecidedness band), not a duplicate, and within the vault exposure gate. The draft time probe deliberately does NOT try to prove the future winner: a market whose outcome is already knowable today is a bad market, so the undecidedness gate rejects exactly the trivially decided drafts a naive dry run would wave through. The genuine settle time guarantee is spec 0007, whose automatic void and refund mean a probe false positive costs a refund, never a stuck market, so no human pre approval is needed. Keeping the model to authoring only, and taking the settlement parameters (resolve_at, the window, the fixed point scale) out of the model's hands into deterministic code, preserves the pure data guarantee that Option 4 would break and blocks a prompt injection from steering settlement; seeding from real feeds avoids the ungrounded output of Option 3. The vault exposure gate keeps unbounded auto opens from starving community and tracer market creation against the finite shared liquidity vault. The cheap swappable model and the cost budget answer the cost force, and reusing OpenRouter, `market_drafts`, the partition validator and `open_market` keeps the factory small. The multi outcome partition model is already general (spec 0007), but the factory only drafts what can trade, so it stays binary until spec 0010 adds multi outcome pricing, then widens by config with no reshape.

## References

**Project sources** (verifiable):
- [spec 0001](../0001-stack-and-architecture/index.md): OpenRouter as the swappable market factory model host, called from the engine.
- [spec 0002](../0002-data-model/index.md): `market_drafts`, `is_ai` markets with no creator, the outcome and binding model.
- [spec 0004](../0004-core-betting-loop/index.md): `open_market` and the `is_ai` on chain handling the publish path uses.
- [spec 0006](../0006-data-feeds-pull-oracle/index.md): the feeds catalog and the resolution read path the validator dry runs against.
- [spec 0007](../0007-resolution-refunds-failure-safety/index.md): the win condition partition validator, the resolvability contract, and the admin void brake.

**Practices and standards**:
- Data anchored generation: seed from real sources so output is grounded, not invented.
- Fail closed validation: an unproven draft never publishes.
- The model authors, data resolves: no model opinion in resolution or in the publish gate.
- Treat model output as untrusted input, validated by deterministic code before any on chain action.
