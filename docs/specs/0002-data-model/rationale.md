# 0002. Core data model, decision record

Reasoning for [index.md](index.md). This file is the why. A build reads `index.md`, not this.

## Context

The product keeps money and market state on Solana, but the app needs fast lists, search, price charts, portfolios, chat, moderation, and a queue of markets an LLM drafts. A pure on chain read for every one of those would be slow and would spend RPC we are trying to save. So the data model has to answer one question first: where does the truth live, and what does Postgres do.

Four forces shape it. Money correctness: balances and positions must have exactly one authority, or reconciliation bugs and double counted funds become inevitable. RPC cost: the app cannot read the chain on every page view, so it needs a local read store. Two languages: the web app (Drizzle) and the engine (sqlx) read the same schema, so one owner must define it or the two drift. Volume: price ticks and feed samples are high write, append mostly time series that plain tables handle poorly at scale.

The market shape is a product force of its own: the events people bet on are not all yes or no. Some are one of several outcomes (which of these happens first), so the model must carry two to eight outcomes from the start, with scalar (a value in a range) left for later.

## Options considered

### Option 1: Solana is the source of truth, Postgres mirrors plus stores off chain data

The program owns balances, positions, market state, resolution, and fees. Postgres mirrors those from chain events for fast reads and holds everything off chain (question text, categories, oracle bindings, feed history, chat, moderation, drafts). Multi outcome via a `market_outcomes` table, exact integer amounts, two TimescaleDB hypertables.

**Pros**:
- One authority for money, so no reconciliation class of bug.
- Fast reads and cheap RPC, because lists, search, and charts hit Postgres, not the chain.
- Fits the pull oracle, which already keeps prices off chain, so a read mirror is the natural shape.

**Cons**:
- An indexer must mirror chain events correctly and idempotently, which is real work.

### Option 2: Postgres is primary, the chain is settlement only

The database holds authoritative balances and the chain only settles payments.

**Pros**:
- Simplest, fastest reads, no indexer.

**Cons**:
- Two sources of truth for money, so the database and the chain can disagree, which is exactly the failure a money system cannot afford.

### Option 3: Minimal database, read everything from the chain

Almost no database; the app reads on chain accounts directly.

**Pros**:
- No mirror to maintain, no drift.

**Cons**:
- Expensive RPC and slow lists, search, and charts, which contradicts the whole RPC cost goal, and no place for off chain data like chat or drafts.

## Rationale

Option 1 is the only one that satisfies both money correctness and RPC cost. Keeping the chain authoritative removes the double counting risk that sinks Option 2, and the read mirror removes the RPC and latency cost that sinks Option 3. It also matches the rest of the system: the pull oracle from spec 0001 already keeps prices off chain and only touches the chain on a trade, so a Postgres read mirror is the shape the architecture already implies. The cost, an indexer that must mirror idempotently, is paid once and is well understood; `trades.tx_sig` uniqueness and a `sync_cursors` row make re mirroring safe.

Multi outcome is modeled as a `market_outcomes` table with a per outcome win condition, so a binary market is just the two outcome case and nothing special. That means the categorical markets you want work now, and scalar can arrive later as a new resolution type without reshaping the model. Amounts are exact integer base units (`NUMERIC(20,0)`, wide enough for a full unsigned 64 bit value) because floating point money silently loses cents, and this mirrors the on chain `u64` exactly. The two high write time series become TimescaleDB hypertables, per the Timescale guidance, so history stays fast and compresses well.

## References

**Project sources** (verifiable):
- [spec 0001](../0001-stack-and-architecture/index.md): the stack (Postgres with TimescaleDB, Drizzle Kit owns migrations, sqlx on the Rust side), the pull oracle keeping prices off chain, and the chain as the money authority.
- `docs/scope/scope.md`, Feature 3: the entities this model must cover and the no breaking migration contract.
- Your local `TikTok-Battle-Bet`: per side cost basis (so a full refund is correct even after a side is sold), and idempotent mirroring of chain events.
- Installed skills that shaped this: `postgres` and `setup-timescaledb-hypertables` (hypertable partitioning, columnstore, retention, exact numeric money, `TIMESTAMPTZ`, `BIGINT` ids) and `drizzle-orm-patterns` (schema and migration patterns).

**Practices and standards**:
- One authority for money; the chain is the source of truth, the database is a read mirror.
- Idempotent event mirroring, keyed on the transaction signature, with a resumable cursor.
- Exact integer money, never floating point.
- Compute derived values (portfolio value, odds percentages) at read time, do not store them.
- Time series data belongs in hypertables with compression, not plain tables.

**Links** (web verified):
- [Drizzle ORM](https://orm.drizzle.team/)
- [TimescaleDB pg-aiguide](https://github.com/timescale/pg-aiguide)
- [Solana developer docs](https://solana.com/docs)
