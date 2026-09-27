// God's Eye View Prediction Market: the one Drizzle owned schema (spec 0002).
//
// Solana is the source of truth for money, positions, market state, resolution,
// and fees. Postgres mirrors that on chain state for fast reads and holds
// everything off chain (question text, feeds, bindings, feed history, news,
// instability, chat, moderation, drafts). Money is exact integer base units
// (never a float); probabilities and prices are numeric in 0..1.
//
// `price_ticks` and `feed_samples` are TimescaleDB hypertables; the hypertable
// conversion, columnstore, dedupe indexes, PostGIS columns, and the single
// global chat room index live in the custom SQL migration beside the generated
// one (drizzle does not model those), see drizzle/0000_*.sql plus the appended
// custom block.

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

// --- Enums (small fixed sets; data sources live in `feeds`, not an enum) ---
export const newsCategory = pgEnum("news_category", [
  "world",
  "tech",
  "finance",
  "commodity",
  "energy",
  "good",
]);
export const instabilityTrend = pgEnum("instability_trend", ["up", "down", "stable"]);
export const marketStatus = pgEnum("market_status", [
  "open",
  "suspended",
  "closed",
  "resolved",
  "voided",
]);
// "dpm" is the dynamic parimutuel pool of spec 0018 (every market since the reset).
export const pricingKind = pgEnum("pricing_kind", ["lmsr", "pot", "cpmm", "dpm"]);
export const winComparator = pgEnum("win_comparator", [
  "gt",
  "gte",
  "lt",
  "lte",
  "range",
  "category",
]);
export const tradeSide = pgEnum("trade_side", ["buy", "sell"]);
// Refund reasons mirror the on-chain void reason codes (spec 0007, spec 0017): 1
// non_resolvable, 2 ambiguous, 3 admin, 4 timeout, 5 feed_gap, 6 event_cancelled,
// 7 dispute_timeout. `oracle_failure` is legacy (never emitted).
export const refundReason = pgEnum("refund_reason", [
  "oracle_failure",
  "void_non_resolvable",
  "admin_void",
  "ambiguous_resolution",
  "timeout_void",
  "feed_gap",
  "event_cancelled",
  "dispute_timeout",
]);
export const draftStatus = pgEnum("draft_status", [
  "pending",
  "approved",
  "rejected",
  "published",
  "rules_ready",
]);
export const chatRoomType = pgEnum("chat_room_type", ["global", "market"]);
export const moderationTarget = pgEnum("moderation_target", [
  "market",
  "message",
  "user",
  "draft",
  "template",
  "region",
  "config",
  "treasury",
  "event", // spec 0017 AC-3 (drizzle/0010)
  "osint_channel", // spec 0021 (drizzle/0026)
  "osint_candidate",
]);
export const moderationAction = pgEnum("moderation_action", [
  "suspend",
  "close",
  "void",
  "delete",
  "ban",
  "approve",
  "reject",
  "unsuspend",
  "unban",
  "grant_admin",
  "revoke_admin",
  "withdraw_treasury",
  "update_config",
  "rotate_oracle",
  "template_change",
  "region_change",
  // spec 0017: dispute decisions and admin proposals (drizzle/0008)
  "decide_dispute",
  "propose_outcome",
  "event_change", // drizzle/0010
  // spec 0021: the admin Channels tab (drizzle/0026)
  "osint_channel_add",
  "osint_channel_update",
  "osint_channel_pause",
  "osint_channel_resume",
  "osint_channel_remove",
  "osint_candidate_approve",
  "osint_candidate_reject",
]);

// --- New enums (specs 0007-0015) ---
export const resolutionAttemptResult = pgEnum("resolution_attempt_result", [
  "resolved",
  "transient_failure",
  "terminal_failure",
  "held",
  "voided",
]);
// Market.hold_kind (spec 0018 AC-6): an early halt still resolves, an admin hold pauses the ladder.
export const marketHoldKind = pgEnum("market_hold_kind", ["early_halt", "admin"]);
export const draftValidationStatus = pgEnum("draft_validation_status", [
  "unvalidated",
  "valid",
  "invalid",
]);
export const draftPublishedBy = pgEnum("draft_published_by", ["system", "admin", "community"]);
export const generationRunStatus = pgEnum("generation_run_status", [
  "running",
  "done",
  "stopped_budget",
  "error",
]);
export const templateAggregation = pgEnum("template_aggregation", [
  "latest",
  "count",
  "min",
  "max",
  "avg",
]);
export const feedAdapterStatus = pgEnum("feed_adapter_status", ["live", "planned", "broken"]);
export const reportStatus = pgEnum("report_status", ["open", "actioned", "dismissed"]);

// --- Event markets and optimistic resolution (spec 0017) ---
export const marketKind = pgEnum("market_kind", [
  "price",
  "quake",
  "fire",
  "flights",
  "truth_posts",
  "mention_count",
  "executive_orders",
  "vote_result",
  "poll_threshold",
  "sports_result",
  "econ_release",
  "hazard",
  "attention",
  "free_form",
  // Spec 0019 AC-18 and AC-21.
  "energy_price",
  "launch",
  "outbreak",
  "sanctions",
  "ground_stop",
  "gps_jam",
  "weather",
  "conflict_count",
]);
export const resolutionMode = pgEnum("resolution_mode", ["direct", "optimistic"]);
export const deadlineKind = pgEnum("deadline_kind", ["by_date", "scheduled_event"]);
export const cancelRule = pgEnum("cancel_rule", ["resolve_no", "void"]);
export const evidenceOrigin = pgEnum("evidence_origin", ["agent", "feed", "user_hint", "admin"]);
export const evidenceSourceKind = pgEnum("evidence_source_kind", [
  "web_page",
  "feed_snapshot",
  "transcript",
  "search_result",
  "api_response",
]);
export const evidenceReviewStatus = pgEnum("evidence_review_status", [
  "pending",
  "checked",
  "rejected",
  "used",
]);
export const proposalStatus = pgEnum("proposal_status", [
  "in_challenge",
  "disputed",
  "finalized",
  "overturned",
  "rejected",
  "voided",
]);
export const disputeDecision = pgEnum("dispute_decision", [
  "upheld",
  "overturned",
  "rejected",
  "voided",
  "timed_out",
]);
export const agentRunKind = pgEnum("agent_run_kind", [
  "propose",
  "check_hint",
  "early_check",
  "recheck",
  "write_rules",
  "approve",
  // spec 0021: the OSINT analyst, its news check and the channel assessment (drizzle/0026)
  "osint_analyze",
  "osint_confirm",
  "osint_assess",
]);
export const agentVerdict = pgEnum("agent_verdict", [
  "propose",
  "no_evidence",
  "not_yet",
  "sources_disagree",
  "escalate",
  "approved",
  "rejected",
  "error",
  "ok", // spec 0021: a finished OSINT run
]);
export const resolutionPath = pgEnum("resolution_path", ["direct", "optimistic", "admin"]);

// Shared column helpers. Drizzle has no bytea builder; the evidence text copy is one.
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });
const amount = (name: string) => numeric(name, { precision: 20, scale: 0 });
const coord = (name: string) => numeric(name, { precision: 9, scale: 6 });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// --- Identity ---
export const users = pgTable("users", {
  id: text("id").primaryKey(), // Privy DID
  walletPubkey: text("wallet_pubkey").notNull().unique(),
  handle: text("handle").unique(),
  avatarUrl: text("avatar_url"),
  isAdmin: boolean("is_admin").notNull().default(false),
  isBanned: boolean("is_banned").notNull().default(false),
  // Spec 0019 AC-15: the user opts in to a public creator profile and leaderboard name.
  publicProfile: boolean("public_profile").notNull().default(false),
  createdAt: createdAt(),
});

// --- Data sources (single catalog; adding a source is data, not a migration) ---
export const feeds = pgTable("feeds", {
  source: text("source").primaryKey(), // e.g. coingecko, usgs, gdelt
  name: text("name").notNull(),
  baseUrl: text("base_url"),
  needsKey: boolean("needs_key").notNull().default(false),
  commercialOk: boolean("commercial_ok").notNull().default(true),
  category: text("category"),
  defaultPollIntervalSecs: integer("default_poll_interval_secs"),
  // Feed adapter readiness (spec 0009): a template can only bind to a `live` feed.
  adapterStatus: feedAdapterStatus("adapter_status").notNull().default("planned"),
});

// --- News and intelligence ---
export const newsItems = pgTable(
  "news_items",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    url: text("url").notNull().unique(),
    source: text("source").references(() => feeds.source),
    category: newsCategory("category"),
    headline: text("headline").notNull(),
    summary: text("summary"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    latitude: coord("latitude"),
    longitude: coord("longitude"),
    region: text("region"),
    country: text("country"),
    sentiment: numeric("sentiment"),
    sentimentLabel: text("sentiment_label"), // 'positive' | 'neutral' | 'negative' (webz.io rows, spec 0016)
    threat: real("threat"), // Jev's 0..4 threat rating for the instability index (cii-v3)
    raw: jsonb("raw"),
  },
  (t) => [
    index("news_items_published_idx").on(t.publishedAt.desc()),
    index("news_items_category_published_idx").on(t.category, t.publishedAt.desc()),
    index("news_items_country_published_idx").on(t.country, t.publishedAt.desc()),
    check(
      "news_items_sentiment_label_check",
      sql`${t.sentimentLabel} is null or ${t.sentimentLabel} in ('positive','neutral','negative')`,
    ),
  ],
);

export const countryInstability = pgTable("country_instability", {
  country: text("country").primaryKey(), // ISO code
  score: numeric("score"),
  trend: instabilityTrend("trend"),
  subU: numeric("sub_u"),
  subC: numeric("sub_c"),
  subS: numeric("sub_s"),
  subI: numeric("sub_i"),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  // cii-v4 (spec 0019 AC-20): the named band, the US travel advisory level, and the
  // score of about a day ago (rotated once a day) for the 24 hour change.
  band: text("band"),
  advisoryLevel: smallint("advisory_level"),
  score24h: numeric("score_24h"),
  score24hAt: timestamp("score_24h_at", { withTimezone: true }),
});

// --- Markets and oracle ---
export const markets = pgTable(
  "markets",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketPubkey: text("market_pubkey").unique(),
    marketId: amount("market_id").unique(),
    creatorUserId: text("creator_user_id").references(() => users.id),
    isAi: boolean("is_ai").notNull().default(false),
    question: text("question").notNull(),
    description: text("description"),
    category: text("category"),
    status: marketStatus("status").notNull().default("open"),
    outcomeCount: smallint("outcome_count").notNull(),
    winningOutcomeIndex: smallint("winning_outcome_index"),
    pricingKind: pricingKind("pricing_kind").notNull(),
    // The pool (spec 0018), mirrored from the Market account and the Traded events
    // (later slot wins): the pot is pool_amount + bonus_amount, the seed's shares
    // sit on every outcome, and the settlement fields are fixed at finalization.
    poolAmount: amount("pool_amount").notNull().default("0"),
    bonusAmount: amount("bonus_amount").notNull().default("0"),
    seedShares: amount("seed_shares"),
    seedCost: amount("seed_cost"),
    payoutMode: smallint("payout_mode"), // 1 winners, 2 refunds, null while open
    winPot: amount("win_pot"),
    winDivisor: amount("win_divisor"),
    refundPot: amount("refund_pot"),
    refundDivisor: amount("refund_divisor"),
    seedDue: amount("seed_due"),
    creatorPubkey: text("creator_pubkey"), // Market.creator; null = AI / no creator
    // Event markets (spec 0017): the kind, how it resolves, and the rules users see.
    kind: marketKind("kind"),
    resolutionMode: resolutionMode("resolution_mode").notNull().default("direct"),
    rulesText: text("rules_text"),
    edgeCases: jsonb("edge_cases"), // spec 0019 AC-2: the five edge cases, action and note each
    deadlineKind: deadlineKind("deadline_kind"),
    cancelRule: cancelRule("cancel_rule"),
    // The event a scheduled_event market rides on (spec 0017 AC-3, drizzle/0009).
    scheduledEventId: bigint("scheduled_event_id", { mode: "bigint" }).references(
      () => scheduledEvents.id,
    ),
    collateralMint: text("collateral_mint"),
    totalVolume: amount("total_volume").notNull().default("0"),
    feeAccrued: amount("fee_accrued").notNull().default("0"),
    protocolFeeBps: integer("protocol_fee_bps"),
    creatorFeeBps: integer("creator_fee_bps"),
    latitude: coord("latitude"),
    longitude: coord("longitude"),
    region: text("region"),
    tradingClosesAt: timestamp("trading_closes_at", { withTimezone: true }),
    // Market.opened_ts: the start of the depth decay the trade quote replays (spec 0010 AC-7).
    openedAt: timestamp("opened_at", { withTimezone: true }),
    resolveAt: timestamp("resolve_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    // Failure safety (spec 0007): void time, the data completeness hold window, the
    // chain's trading halt kind (spec 0018 AC-6), and the users' remaining cost basis.
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    holdUntil: timestamp("hold_until", { withTimezone: true }),
    holdKind: marketHoldKind("hold_kind"),
    costBasisTotal: amount("cost_basis_total").notNull().default("0"),
    createdAt: createdAt(),
    chainSyncedAt: timestamp("chain_synced_at", { withTimezone: true }),
    // spec 0016: the country a market belongs to (ISO2, set at creation or by the
    // engine from its coordinates), the instrument a price market resolves on, and
    // the read slot of the last account snapshot (later slot wins on upsert).
    country: text("country"),
    instrumentId: bigint("instrument_id", { mode: "bigint" }).references(() => instruments.id),
    slot: bigint("slot", { mode: "bigint" }),
  },
  (t) => [
    check("markets_outcome_count_range", sql`${t.outcomeCount} between 2 and 8`),
    index("markets_status_idx").on(t.status),
    index("markets_resolve_at_idx").on(t.resolveAt),
    index("markets_country_status_idx").on(t.country, t.status),
  ],
);

export const marketOutcomes = pgTable(
  "market_outcomes",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    outcomeIndex: smallint("outcome_index").notNull(),
    label: text("label").notNull(),
    currentPrice: numeric("current_price"), // the chance q_i^2 / sum q^2, 0..1 (spec 0018 AC-5)
    sharesOut: amount("shares_out"), // Market.q[i], the seed's shares included
    winComparator: winComparator("win_comparator"),
    winLo: numeric("win_lo"),
    winHi: numeric("win_hi"), // half open [win_lo, win_hi) for range
    winCategory: text("win_category"),
    slot: bigint("slot", { mode: "bigint" }), // read slot of the last price snapshot (spec 0016)
  },
  (t) => [uniqueIndex("market_outcomes_market_outcome_uk").on(t.marketId, t.outcomeIndex)],
);

export const oracleBindings = pgTable("oracle_bindings", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  marketId: bigint("market_id", { mode: "bigint" })
    .notNull()
    .unique()
    .references(() => markets.id),
  feedSource: text("feed_source").references(() => feeds.source),
  metric: text("metric"),
  params: jsonb("params"), // region, field selector, aggregation, unit
  resolutionWindowSecs: integer("resolution_window_secs"),
  bindingHash: text("binding_hash"), // matches on chain Market.binding_hash
  canonicalPayload: jsonb("canonical_payload"),
  lastObservedValue: numeric("last_observed_value"),
  lastObservedAt: timestamp("last_observed_at", { withTimezone: true }),
});

// --- Trading, events, payouts ---
export const positions = pgTable(
  "positions",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    // spec 0016: the wallet is the identity of a mirror row (the engine never sees
    // a Privy id); user_id is back filled by the web on sign in.
    walletPubkey: text("wallet_pubkey").notNull(),
    userId: text("user_id").references(() => users.id),
    outcomeIndex: smallint("outcome_index").notNull(),
    shares: amount("shares"),
    costBasis: amount("cost_basis"),
    positionPubkey: text("position_pubkey"),
    slot: bigint("slot", { mode: "bigint" }), // read slot of the account snapshot; later wins
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("positions_market_wallet_outcome_uk").on(
      t.marketId,
      t.walletPubkey,
      t.outcomeIndex,
    ),
    index("positions_wallet_idx").on(t.walletPubkey),
  ],
);

export const trades = pgTable(
  "trades",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    walletPubkey: text("wallet_pubkey").notNull(), // spec 0016: wallet is the identity
    userId: text("user_id").references(() => users.id),
    outcomeIndex: smallint("outcome_index").notNull(),
    side: tradeSide("side").notNull(),
    shares: amount("shares"),
    cost: amount("cost"),
    protocolFee: amount("protocol_fee"), // the platform part (reserve refill plus treasury)
    creatorFee: amount("creator_fee"),
    poolFee: amount("pool_fee"), // the fee part that stays in the pool as its bonus (spec 0018 AC-4)
    costBasisRemoved: amount("cost_basis_removed"), // cost basis released on a sell (spec 0010, realized P&L)
    price: numeric("price"), // traded outcome's price after the trade (0..1)
    pricesAfter: jsonb("prices_after"), // bps per outcome after the trade (spec 0016 AC-4), the chart source
    txSig: text("tx_sig").notNull().unique(),
    slot: bigint("slot", { mode: "bigint" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("trades_market_slot_idx").on(t.marketId, t.slot),
    index("trades_wallet_created_idx").on(t.walletPubkey, t.createdAt.desc()),
  ],
);

export const claims = pgTable("claims", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  marketId: bigint("market_id", { mode: "bigint" })
    .notNull()
    .references(() => markets.id),
  walletPubkey: text("wallet_pubkey").notNull(), // spec 0016
  userId: text("user_id").references(() => users.id),
  outcomeIndex: smallint("outcome_index").notNull(),
  sharesRedeemed: amount("shares_redeemed"),
  payoutAmount: amount("payout_amount"),
  costBasis: amount("cost_basis"), // the position's cost basis at claim (realized P&L)
  txSig: text("tx_sig").notNull().unique(),
  slot: bigint("slot", { mode: "bigint" }),
  createdAt: createdAt(),
});

// Hypertables (converted in the custom SQL migration; no id PK, time is the
// partitioning dimension, dedupe indexes include time per TimescaleDB rules).
export const priceTicks = pgTable("price_ticks", {
  time: timestamp("time", { withTimezone: true }).notNull(),
  marketId: bigint("market_id", { mode: "bigint" }).notNull(),
  outcomeIndex: smallint("outcome_index").notNull(),
  price: numeric("price"), // 0..1
  slot: bigint("slot", { mode: "bigint" }),
});

export const feedSamples = pgTable("feed_samples", {
  time: timestamp("time", { withTimezone: true }).notNull(),
  source: text("source")
    .notNull()
    .references(() => feeds.source),
  metric: text("metric"),
  value: numeric("value"),
  category: text("category"),
  latitude: coord("latitude"),
  longitude: coord("longitude"),
  raw: jsonb("raw"),
});

// --- Resolution and money ---
export const resolutions = pgTable("resolutions", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  marketId: bigint("market_id", { mode: "bigint" })
    .notNull()
    .unique()
    .references(() => markets.id),
  winningOutcomeIndex: smallint("winning_outcome_index"),
  observedValue: numeric("observed_value"),
  observedCategory: text("observed_category"),
  observedAt: timestamp("observed_at", { withTimezone: true }),
  feedSampleRef: jsonb("feed_sample_ref"),
  oraclePubkey: text("oracle_pubkey"),
  oracleSignature: text("oracle_signature"),
  signedPayload: jsonb("signed_payload"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  txSig: text("tx_sig"),
  notes: text("notes"),
  // Failure safety (spec 0007): a flagged/held resolution awaiting review, and the
  // void reason when the market voided instead of resolving.
  flagged: boolean("flagged").notNull().default(false),
  flagReason: text("flag_reason"),
  voidReason: text("void_reason"), // void_non_resolvable|ambiguous_resolution|admin_void|timeout_void|feed_gap|event_cancelled|dispute_timeout
  // Spec 0017: the proposal an optimistic market resolved through, and how it resolved.
  proposalId: bigint("proposal_id", { mode: "bigint" }).references(() => marketProposals.id),
  path: resolutionPath("path"),
});

export const refunds = pgTable("refunds", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  marketId: bigint("market_id", { mode: "bigint" })
    .notNull()
    .references(() => markets.id),
  walletPubkey: text("wallet_pubkey").notNull(), // spec 0016
  userId: text("user_id").references(() => users.id),
  amount: amount("amount"),
  reason: refundReason("reason"),
  costBasis: amount("cost_basis"), // equals `amount` for a void refund
  txSig: text("tx_sig").unique(), // idempotent refund settlement (spec 0007); multiple NULLs allowed
  slot: bigint("slot", { mode: "bigint" }),
  createdAt: createdAt(),
});

export const creatorEarnings = pgTable("creator_earnings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id),
  totalEarned: amount("total_earned").notNull().default("0"),
  claimable: amount("claimable").notNull().default("0"),
  claimed: amount("claimed").notNull().default("0"),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
});

// --- Supply, social, moderation, index ---
export const marketDrafts = pgTable(
  "market_drafts",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    question: text("question").notNull(),
    category: text("category"),
    proposedBinding: jsonb("proposed_binding"),
    proposedOutcomes: jsonb("proposed_outcomes"),
    proposedLocation: jsonb("proposed_location"),
    proposedResolveAt: timestamp("proposed_resolve_at", { withTimezone: true }),
    status: draftStatus("status").notNull().default("pending"),
    genModel: text("gen_model"),
    genCost: numeric("gen_cost"),
    reviewedBy: text("reviewed_by").references(() => users.id),
    // LLM factory (spec 0008): validation axis (separate from the lifecycle status),
    // dedup, the generation audit trail, and publish idempotency.
    validationStatus: draftValidationStatus("validation_status").notNull().default("unvalidated"),
    validationErrors: jsonb("validation_errors"),
    dedupHash: text("dedup_hash"),
    sourceSeed: jsonb("source_seed"),
    rawPrompt: text("raw_prompt"),
    rawResponse: text("raw_response"),
    modelVersion: text("model_version"),
    samplingParams: jsonb("sampling_params"),
    genRunId: bigint("gen_run_id", { mode: "bigint" }).references(() => marketGenerationRuns.id),
    publishedBy: draftPublishedBy("published_by"),
    intendedMarketPubkey: text("intended_market_pubkey"), // publish idempotency key
    publishAttempts: integer("publish_attempts").notNull().default(0),
    publishError: text("publish_error"),
    // Community templates (spec 0009).
    templateId: bigint("template_id", { mode: "bigint" }).references(() => marketTemplates.id),
    filledParams: jsonb("filled_params"),
    creatorUserId: text("creator_user_id").references(() => users.id),
    resolvedBinding: jsonb("resolved_binding"),
    // Event markets (spec 0017): the same rule fields as markets, the user's own
    // question for a free form market, and the agent's approval reason (AC-29).
    kind: marketKind("kind"),
    resolutionMode: resolutionMode("resolution_mode"),
    rulesText: text("rules_text"),
    edgeCases: jsonb("edge_cases"), // spec 0019 AC-2: the five edge cases, action and note each
    deadlineKind: deadlineKind("deadline_kind"),
    cancelRule: cancelRule("cancel_rule"),
    userQuestion: text("user_question"),
    approvalReason: text("approval_reason"),
    // Spec 0019 AC-14: the model's prior for the first outcome and the prompt's version.
    aiPriorBps: integer("ai_prior_bps"),
    promptVersion: text("prompt_version"),
    scheduledEventId: bigint("scheduled_event_id", { mode: "bigint" }).references(
      () => scheduledEvents.id,
    ),
    // Typed: drafts and seeds reference each other.
    topicSeedId: bigint("topic_seed_id", { mode: "bigint" }).references(
      (): AnyPgColumn => topicSeeds.id,
    ),
    createdAt: createdAt(),
  },
  (t) => [index("market_drafts_dedup_idx").on(t.dedupHash)],
);

export const chatRooms = pgTable(
  "chat_rooms",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    type: chatRoomType("type").notNull(),
    marketId: bigint("market_id", { mode: "bigint" }).references(() => markets.id),
  },
  (t) => [uniqueIndex("chat_rooms_type_market_uk").on(t.type, t.marketId)],
  // The single global room is enforced by a partial unique index added in the
  // custom SQL migration: UNIQUE (type) WHERE type = 'global'.
);

export const chatMessages = pgTable("chat_messages", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  roomId: bigint("room_id", { mode: "bigint" })
    .notNull()
    .references(() => chatRooms.id),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  body: text("body").notNull(),
  createdAt: createdAt(),
  isDeleted: boolean("is_deleted").notNull().default(false),
  deletedBy: text("deleted_by").references(() => users.id),
});

export const moderationActions = pgTable("moderation_actions", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  actorUserId: text("actor_user_id")
    .notNull()
    .references(() => users.id),
  targetType: moderationTarget("target_type").notNull(),
  targetId: text("target_id"),
  action: moderationAction("action").notNull(),
  reason: text("reason"),
  detail: jsonb("detail"), // amount, config diff, old/new pubkey, etc. (spec 0015)
  createdAt: createdAt(),
});

export const syncCursors = pgTable("sync_cursors", {
  name: text("name").primaryKey(),
  lastSlot: bigint("last_slot", { mode: "bigint" }),
  lastSig: text("last_sig"),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
});

// --- Resolution failure safety (spec 0007) ---
export const resolutionAttempts = pgTable(
  "resolution_attempts",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    attemptNo: integer("attempt_no").notNull(),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull().defaultNow(),
    result: resolutionAttemptResult("result").notNull(),
    failureKind: text("failure_kind"), // feed_unreachable|no_quorum|ws_gap|ambiguous|invalid_binding
    observedValue: numeric("observed_value"),
    observedCategory: text("observed_category"),
    detail: jsonb("detail"),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("resolution_attempts_market_attempt_uk").on(t.marketId, t.attemptNo),
    index("resolution_attempts_next_retry_idx").on(t.nextRetryAt),
  ],
);

// --- LLM market factory (spec 0008) ---
export const marketGenerationRuns = pgTable("market_generation_runs", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  model: text("model"),
  seedCount: integer("seed_count"),
  draftedCount: integer("drafted_count"),
  validCount: integer("valid_count"),
  publishedCount: integer("published_count"),
  rejectedCount: integer("rejected_count"),
  rejectReasons: jsonb("reject_reasons"),
  totalCost: numeric("total_cost"),
  status: generationRunStatus("status").notNull().default("running"),
});

// --- Community markets from templates (spec 0009) ---
export const marketTemplates = pgTable("market_templates", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  slug: text("slug").notNull().unique(),
  category: text("category"),
  titleTemplate: text("title_template").notNull(), // typed blanks only, no free text
  description: text("description"),
  feedSource: text("feed_source").references(() => feeds.source),
  metric: text("metric"),
  aggregation: templateAggregation("aggregation"),
  winComparator: winComparator("win_comparator"),
  userParams: jsonb("user_params"),
  derivedParams: jsonb("derived_params"),
  minHorizonSecs: integer("min_horizon_secs"),
  maxHorizonSecs: integer("max_horizon_secs"),
  minTradingWindowSecs: integer("min_trading_window_secs"),
  isActive: boolean("is_active").notNull().default(true),
  version: integer("version").notNull().default(1),
  createdBy: text("created_by").references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
});

export const regions = pgTable("regions", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  slug: text("slug").notNull().unique(),
  label: text("label"),
  geometry: jsonb("geometry"), // bbox or polygon
  appliesTo: text("applies_to"), // feed or metric scope
});

export const marketCreationGrants = pgTable(
  "market_creation_grants",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    marketId: bigint("market_id", { mode: "bigint" }).references(() => markets.id),
    createdAt: createdAt(),
  },
  (t) => [index("market_creation_grants_user_created_idx").on(t.userId, t.createdAt)],
);

// --- Reports (chat: spec 0013; markets: spec 0015; shared report_status) ---
export const chatReports = pgTable(
  "chat_reports",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    messageId: bigint("message_id", { mode: "bigint" })
      .notNull()
      .references(() => chatMessages.id),
    reporterUserId: text("reporter_user_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason"),
    createdAt: createdAt(),
    status: reportStatus("status").notNull().default("open"),
    resolvedBy: text("resolved_by").references(() => users.id),
    resolutionActionId: bigint("resolution_action_id", { mode: "bigint" }).references(
      () => moderationActions.id,
    ),
  },
  (t) => [
    uniqueIndex("chat_reports_message_reporter_uk").on(t.messageId, t.reporterUserId),
    index("chat_reports_status_idx").on(t.status),
  ],
);

export const marketReports = pgTable(
  "market_reports",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    reporterUserId: text("reporter_user_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason"),
    createdAt: createdAt(),
    status: reportStatus("status").notNull().default("open"),
    resolvedBy: text("resolved_by").references(() => users.id),
    resolutionActionId: bigint("resolution_action_id", { mode: "bigint" }).references(
      () => moderationActions.id,
    ),
  },
  (t) => [
    uniqueIndex("market_reports_market_reporter_uk").on(t.marketId, t.reporterUserId),
    index("market_reports_status_idx").on(t.status),
  ],
);

// --- Faucet grants (spec 0004 AC-2): our own rate limiter, one row per grant.
// The faucet route serializes per user with a Postgres advisory lock and refuses
// a new grant inside the cooldown window. No third-party rate limiter.
export const faucetGrants = pgTable(
  "faucet_grants",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: text("user_id").notNull(),
    wallet: text("wallet").notNull(),
    usdcE6: amount("usdc_e6"),
    solLamports: amount("sol_lamports"),
    txSig: text("tx_sig"),
    createdAt: createdAt(),
  },
  (t) => [index("faucet_grants_user_created_idx").on(t.userId, t.createdAt.desc())],
);

// --- DB first platform correction (spec 0016) ---
// The engine writes every feed and the chain mirror; the web reads rows only.
// Railway's managed Postgres has no TimescaleDB or PostGIS, so history tables are
// plain tables with time indexes and geometry is lat/lon columns with btree
// indexes (the engine tags the country at ingest instead of a polygon query).

/** Current world state per layer: one row per live thing, upserted on every ingest. */
export const mapEventsLatest = pgTable(
  "map_events_latest",
  {
    layer: text("layer").notNull(),
    eventKey: text("event_key").notNull(),
    name: text("name").notNull(),
    latitude: coord("latitude").notNull(),
    longitude: coord("longitude").notNull(),
    country: text("country"), // ISO2 tagged at ingest (spec 0016 click model child)
    props: jsonb("props").notNull(), // the card fields, exactly the keys the ingest writes
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }), // observed_at + the layer's current window
  },
  (t) => [
    uniqueIndex("map_events_latest_pk").on(t.layer, t.eventKey),
    index("map_events_latest_layer_observed_idx").on(t.layer, t.observedAt.desc()),
    index("map_events_latest_layer_geo_idx").on(t.layer, t.latitude, t.longitude),
    index("map_events_latest_country_layer_idx").on(t.country, t.layer),
  ],
);

/** Curated stocks and crypto (spec 0016 market sources child), seeded by migration. */
export const instruments = pgTable(
  "instruments",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    symbol: text("symbol").notNull().unique(), // Finnhub form for stocks, CoinGecko id for crypto
    yahooSymbol: text("yahoo_symbol").notNull(),
    googleSymbol: text("google_symbol").notNull(),
    binanceSymbol: text("binance_symbol"), // crypto only
    name: text("name").notNull(),
    kind: text("kind").notNull(), // 'stock' | 'crypto'
    exchange: text("exchange").notNull(),
    exchangeLat: coord("exchange_lat").notNull(),
    exchangeLon: coord("exchange_lon").notNull(),
    tier: smallint("tier").notNull().default(2), // 1 = polled every 60 s on the anchor source
    active: boolean("active").notNull().default(true),
  },
  (t) => [check("instruments_kind_check", sql`${t.kind} in ('stock','crypto')`)],
);

/** Observed prices (never an average), one row per instrument per fetch. */
export const quotes = pgTable(
  "quotes",
  {
    time: timestamp("time", { withTimezone: true }).notNull(),
    instrumentId: bigint("instrument_id", { mode: "bigint" })
      .notNull()
      .references(() => instruments.id),
    price: numeric("price", { precision: 20, scale: 8 }).notNull(),
    prevClose: numeric("prev_close", { precision: 20, scale: 8 }),
    source: text("source").notNull(),
    sourcesAgreeing: smallint("sources_agreeing").notNull().default(1),
  },
  (t) => [
    uniqueIndex("quotes_instrument_time_uk").on(t.instrumentId, t.time),
    index("quotes_instrument_time_idx").on(t.instrumentId, t.time.desc()),
  ],
);

/** The whole country brief, rebuilt by the engine; one row per country, always present. */
export const countryBriefs = pgTable("country_briefs", {
  country: text("country").primaryKey(), // ISO2
  brief: jsonb("brief").notNull(),
  computedAt: timestamp("computed_at", { withTimezone: true }).notNull(),
});

/** One row per scheduler job: the freshness key for stale badges (spec 0016 AC-7). */
export const feedJobs = pgTable("feed_jobs", {
  job: text("job").primaryKey(),
  layer: text("layer"),
  source: text("source").references(() => feeds.source),
  intervalSecs: integer("interval_secs").notNull(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }), // advances only when last_count > 0
  lastError: text("last_error"),
  lastCount: integer("last_count"),
});

/** Monthly request budgets for metered providers (webz.io), written with the rows. */
export const apiBudgets = pgTable(
  "api_budgets",
  {
    provider: text("provider").notNull(),
    period: timestamp("period", { withTimezone: true }).notNull(), // month start, UTC
    used: integer("used").notNull().default(0),
    cap: integer("cap").notNull(),
  },
  (t) => [uniqueIndex("api_budgets_pk").on(t.provider, t.period)],
);

/** Mirrored session keys (spec 0016 sessions child). */
export const sessions = pgTable(
  "sessions",
  {
    sessionPubkey: text("session_pubkey").primaryKey(),
    walletPubkey: text("wallet_pubkey").notNull(),
    expiresTs: bigint("expires_ts", { mode: "bigint" }).notNull(),
    maxSpendE6: amount("max_spend_e6").notNull(),
    spentE6: amount("spent_e6").notNull().default("0"),
    solLamports: bigint("sol_lamports", { mode: "bigint" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdTxSig: text("created_tx_sig"),
    slot: bigint("slot", { mode: "bigint" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [index("sessions_wallet_idx").on(t.walletPubkey)],
);

/** A confirmed transaction the submit path could not mirror; the engine drains it. */
export const mirrorBacklog = pgTable("mirror_backlog", {
  txSig: text("tx_sig").primaryKey(),
  kind: text("kind"),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
});

// --- Optimistic resolution (spec 0017, migration part 1) ---

/** Every agent run: proposals, hint checks, rule writing and approvals (AC-20, AC-29). */
export const agentRuns = pgTable(
  "agent_runs",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketId: bigint("market_id", { mode: "bigint" }).references(() => markets.id),
    // A rules or approval run happens on a draft, before any market exists.
    draftId: bigint("draft_id", { mode: "bigint" }).references(() => marketDrafts.id),
    kind: agentRunKind("kind").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    model: text("model"),
    prompt: text("prompt"),
    response: text("response"),
    evidenceIds: jsonb("evidence_ids"),
    counts: jsonb("counts"),
    verdict: agentVerdict("verdict"),
    reason: text("reason"),
    outcomeIndex: smallint("outcome_index"),
    observedValue: numeric("observed_value"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    error: text("error"),
    promptVersion: text("prompt_version"), // spec 0019 AC-14
  },
  (t) => [
    index("agent_runs_market_started_idx").on(t.marketId, t.startedAt),
    index("agent_runs_started_idx").on(t.startedAt),
  ],
);

/** Mirrored on chain proposals, one per market and round (AC-13). */
export const marketProposals = pgTable(
  "market_proposals",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    round: integer("round").notNull(),
    proposalPubkey: text("proposal_pubkey"),
    proposerPubkey: text("proposer_pubkey"),
    outcomeIndex: smallint("outcome_index").notNull(),
    observedValue: numeric("observed_value"),
    evidenceBundleSha256: text("evidence_bundle_sha256"),
    bondAmount: amount("bond_amount"),
    proposedAt: timestamp("proposed_at", { withTimezone: true }),
    challengeEndsAt: timestamp("challenge_ends_at", { withTimezone: true }),
    isEarly: boolean("is_early").notNull().default(false),
    status: proposalStatus("status").notNull().default("in_challenge"),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    agentRunId: bigint("agent_run_id", { mode: "bigint" }).references(() => agentRuns.id),
    txSig: text("tx_sig"),
    slot: bigint("slot", { mode: "bigint" }),
  },
  (t) => [uniqueIndex("market_proposals_market_round_uk").on(t.marketId, t.round)],
);

/** The evidence behind a proposal: fetched pages, feed snapshots, transcripts, hints (AC-10). */
export const evidence = pgTable(
  "evidence",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    proposalId: bigint("proposal_id", { mode: "bigint" }).references(() => marketProposals.id),
    origin: evidenceOrigin("origin").notNull(),
    submittedByWallet: text("submitted_by_wallet"),
    url: text("url"),
    registrableDomain: text("registrable_domain"),
    sourceKind: evidenceSourceKind("source_kind").notNull(),
    transcriptId: bigint("transcript_id", { mode: "bigint" }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    httpStatus: smallint("http_status"),
    contentSha256: text("content_sha256"), // hex of the raw 32 byte digest
    contentGz: bytea("content_gz"), // nulled 90 days after the market finalizes
    title: text("title"),
    eventDateDetected: date("event_date_detected"),
    excerpt: text("excerpt"),
    reviewStatus: evidenceReviewStatus("review_status").notNull().default("pending"),
    reviewNote: text("review_note"),
    // A post's own id and time (drizzle/0007): one row per post and market, AC-8.
    externalRef: text("external_ref"),
    eventAt: timestamp("event_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("evidence_market_created_idx").on(t.marketId, t.createdAt),
    uniqueIndex("evidence_market_external_ref_uk")
      .on(t.marketId, t.externalRef)
      .where(sql`${t.externalRef} IS NOT NULL`),
    index("evidence_market_event_at_idx").on(t.marketId, t.eventAt),
  ],
);

/** Mirrored disputes and their decisions (AC-14, AC-17, AC-18, AC-23). */
export const marketDisputes = pgTable("market_disputes", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  proposalId: bigint("proposal_id", { mode: "bigint" })
    .notNull()
    .unique()
    .references(() => marketProposals.id),
  disputerPubkey: text("disputer_pubkey").notNull(),
  bondAmount: amount("bond_amount"),
  reason: text("reason"),
  reasonSha256: text("reason_sha256"),
  evidenceId: bigint("evidence_id", { mode: "bigint" }).references(() => evidence.id),
  disputedAt: timestamp("disputed_at", { withTimezone: true }),
  decision: disputeDecision("decision"),
  decidedOutcomeIndex: smallint("decided_outcome_index"),
  decidedBy: text("decided_by").references(() => users.id),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  payoutDisputer: amount("payout_disputer"),
  payoutProposer: amount("payout_proposer"),
  protocolCut: amount("protocol_cut"),
  alarmLevel: smallint("alarm_level").notNull().default(0),
  txSig: text("tx_sig"),
  slot: bigint("slot", { mode: "bigint" }),
});

// --- Scheduled events, transcripts and topic seeds (spec 0017, drizzle/0009) ---
export const scheduledEventKind = pgEnum("scheduled_event_kind", [
  "speech",
  "press_conference",
  "match",
  "race",
  "data_release",
  "legislative_session",
  "poll_publication",
  "other",
]);
export const scheduledEventStatus = pgEnum("scheduled_event_status", [
  "scheduled",
  "live",
  "finished",
  "cancelled",
  "postponed",
]);
export const transcriptSource = pgEnum("transcript_source", ["factbase", "youtube", "other"]);
export const topicSeedSource = pgEnum("topic_seed_source", [
  "news",
  "polymarket",
  "kalshi",
  "calendar",
  "breaking", // spec 0019 AC-26
  "osint", // spec 0021 AC-14
]);

/** Events that drive trading close and cancellation (AC-3). */
export const scheduledEvents = pgTable(
  "scheduled_events",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    kind: scheduledEventKind("kind").notNull(),
    title: text("title").notNull(),
    subject: text("subject"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    country: text("country"),
    source: text("source").notNull(),
    externalRef: text("external_ref").notNull(),
    status: scheduledEventStatus("status").notNull().default("scheduled"),
    statusCheckedAt: timestamp("status_checked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("scheduled_events_source_ref_uk").on(t.source, t.externalRef),
    index("scheduled_events_starts_idx").on(t.startsAt),
  ],
);

/** One transcript per source and reference, shared by every market on the event (AC-11). */
export const transcripts = pgTable(
  "transcripts",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    scheduledEventId: bigint("scheduled_event_id", { mode: "bigint" }).references(
      () => scheduledEvents.id,
    ),
    source: transcriptSource("source").notNull(),
    sourceRef: text("source_ref").notNull(),
    title: text("title"),
    eventDate: date("event_date"),
    segments: jsonb("segments").notNull(), // [{ speaker, start_secs, text }]
    speechOnly: boolean("speech_only").notNull().default(false),
    wordCount: integer("word_count").notNull().default(0),
    contentSha256: text("content_sha256").notNull(),
    firstSeenSha256At: timestamp("first_seen_sha256_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("transcripts_source_ref_uk").on(t.source, t.sourceRef)],
);

/** Event ideas for the factory (AC-5): news, Polymarket and Kalshi trends, calendars. */
export const topicSeeds = pgTable(
  "topic_seeds",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    source: topicSeedSource("source").notNull(),
    title: text("title").notNull(),
    url: text("url"),
    externalRef: text("external_ref").notNull(),
    score: doublePrecision("score").notNull().default(0),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    draftId: bigint("draft_id", { mode: "bigint" }).references((): AnyPgColumn => marketDrafts.id),
    // When the seed's event starts per its source; a market is drafted only before it.
    startsAt: timestamp("starts_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("topic_seeds_source_ref_uk").on(t.source, t.externalRef)],
);

/** The engine's hourly log of FAA ground stops and delay programs (spec 0019 AC-18). */
export const groundStopLog = pgTable(
  "ground_stop_log",
  {
    airport: text("airport").notNull(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    kind: text("kind").notNull(), // ground_stop or ground_delay
    reason: text("reason"),
  },
  (t) => [primaryKey({ columns: [t.airport, t.hour, t.kind] })],
);

/** Conflict days per country and source, folded hourly from the conflict layer (spec 0019 AC-19). */
export const conflictDayLog = pgTable(
  "conflict_day_log",
  {
    country: text("country").notNull(),
    day: date("day").notNull(),
    source: text("source").notNull(), // gdelt or ucdp
    events: integer("events").notNull(),
  },
  (t) => [primaryKey({ columns: [t.country, t.day, t.source] })],
);

/** US travel advisory levels per country (spec 0019 AC-20, the index floors). */
export const travelAdvisories = pgTable("travel_advisories", {
  country: text("country").primaryKey(),
  level: smallint("level").notNull(),
  title: text("title"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Military aircraft over a country per hour (spec 0019 AC-20, the security part). */
export const militaryFlightLog = pgTable(
  "military_flight_log",
  {
    country: text("country").notNull(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    aircraft: integer("aircraft").notNull(),
  },
  (t) => [primaryKey({ columns: [t.country, t.hour] })],
);

/** A 24 hour index change of at least 15, once a day per country (spec 0019 AC-20). */
export const instabilityAlerts = pgTable(
  "instability_alerts",
  {
    country: text("country").notNull(),
    day: date("day").notNull(),
    score: numeric("score").notNull(),
    delta: numeric("delta").notNull(),
    band: text("band"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.country, t.day] })],
);

/** GPS interference per 1 degree cell and hour from our flight readings (spec 0019 AC-21). */
export const gpsJamLog = pgTable(
  "gps_jam_log",
  {
    cellLat: integer("cell_lat").notNull(),
    cellLon: integer("cell_lon").notNull(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    aircraft: integer("aircraft").notNull(),
    degraded: integer("degraded").notNull(), // NACp 7 or below
  },
  (t) => [primaryKey({ columns: [t.cellLat, t.cellLon, t.hour] })],
);

// --- Alerts (spec 0019 AC-23 to AC-25) ---
/** A starred market with the user's alert lines and what was already sent. */
export const watchlist = pgTable(
  "watchlist",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    chanceAboveBps: integer("chance_above_bps"),
    chanceBelowBps: integer("chance_below_bps"),
    notifyClose: boolean("notify_close").notNull().default(true),
    notifyResolved: boolean("notify_resolved").notNull().default(true),
    lastChanceBps: integer("last_chance_bps"),
    closeNotified: boolean("close_notified").notNull().default(false),
    resolvedNotified: boolean("resolved_notified").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.marketId] })],
);

/** A user follows a trader's wallet (alerts on their trades while their profile is public). */
export const follows = pgTable(
  "follows",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    wallet: text("wallet").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.wallet] }), index("follows_wallet_idx").on(t.wallet)],
);

/** A rectangle or circle on the map whose new events and markets alert the user. */
export const watchAreas = pgTable(
  "watch_areas",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    shape: jsonb("shape").notNull(), // {kind:"rect",bbox} | {kind:"circle",center,radius_km}
    layers: text("layers")
      .array()
      .notNull()
      .default(sql`'{}'`),
    markets: boolean("markets").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("watch_areas_user_idx").on(t.userId)],
);

/** The in app inbox; `dedup` makes every alert land once. */
export const notifications = pgTable(
  "notifications",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    url: text("url"),
    marketId: text("market_id"),
    dedup: text("dedup"),
    createdAt: createdAt(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("notifications_dedup_uk")
      .on(t.userId, t.dedup)
      .where(sql`${t.dedup} IS NOT NULL`),
    index("notifications_user_idx").on(t.userId, t.createdAt.desc()),
  ],
);

/** A browser's web push subscription. */
export const pushSubscriptions = pgTable("push_subscriptions", {
  endpoint: text("endpoint").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: createdAt(),
});

/** A user's Telegram chat, linked with a one time code sent to the bot. */
export const telegramLinks = pgTable("telegram_links", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id),
  chatId: bigint("chat_id", { mode: "bigint" }),
  code: text("code").unique(),
  codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
  linkedAt: timestamp("linked_at", { withTimezone: true }),
});

/** Each alert stream's place (the last id or time it handled). */
export const alertCursors = pgTable("alert_cursors", {
  name: text("name").primaryKey(),
  value: bigint("value", { mode: "bigint" }).notNull(),
});

/** The analysis snapshots of spec 0019 AC-28, one row per kind, every 30 minutes. */
export const analysisSnapshots = pgTable("analysis_snapshots", {
  kind: text("kind").primaryKey(), // keyword_spikes | anomalies | convergence
  body: jsonb("body").notNull(),
  computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The mirror of the program's exit orders (spec 0019 AC-32), one per wallet,
 * market, outcome and direction; written from the ExitOrder events. */
export const exitOrders = pgTable(
  "exit_orders",
  {
    marketId: bigint("market_id", { mode: "bigint" })
      .notNull()
      .references(() => markets.id),
    walletPubkey: text("wallet_pubkey").notNull(),
    outcomeIndex: smallint("outcome_index").notNull(),
    direction: smallint("direction").notNull(), // 0 at or above, 1 at or below
    triggerBps: integer("trigger_bps").notNull(),
    shares: amount("shares").notNull(),
    minPayout: amount("min_payout").notNull(),
    status: text("status").notNull().default("open"), // open | executed | cancelled
    payout: amount("payout"),
    txSig: text("tx_sig"),
    slot: bigint("slot", { mode: "bigint" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.marketId, t.walletPubkey, t.outcomeIndex, t.direction] })],
);

// --- Spec 0021: OSINT channel intelligence (drizzle/0026) ---------------------------

export const osintCategory = pgEnum("osint_category", [
  "finance",
  "crypto",
  "politics",
  "disaster",
  "tech",
  "news",
  "conflict",
]);
/** The side a channel speaks for; confirmation, refutation and the analysis use only this. */
export const osintCamp = pgEnum("osint_camp", [
  "russia",
  "russia_opposition",
  "ukraine",
  "israel",
  "palestine",
  "iran_axis",
  "iran_opposition",
  "gulf",
  "turkey",
  "sudan_rsf",
  "us_government",
  "western_media",
  "neutral",
  "other",
]);
export const osintStance = pgEnum("osint_stance", ["asserts", "attributes", "refutes"]);
export const osintChannelStatus = pgEnum("osint_channel_status", ["active", "paused", "removed"]);
export const osintEventStatus = pgEnum("osint_event_status", [
  "claim",
  "confirmed",
  "contradicted",
]);
export const osintCandidateStatus = pgEnum("osint_candidate_status", [
  "pending",
  "approved",
  "rejected",
]);

export const osintChannels = pgTable(
  "osint_channels",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    handle: text("handle").notNull(),
    title: text("title"),
    category: osintCategory("category").notNull(),
    camp: osintCamp("camp").notNull(),
    bloc: text("bloc").notNull(), // the display label
    language: text("language").notNull(),
    homeIso: text("home_iso"),
    verified: boolean("verified").notNull().default(false),
    status: osintChannelStatus("status").notNull().default("active"),
    statusReason: text("status_reason"),
    trustPrior: real("trust_prior").notNull(),
    confirmedCount: integer("confirmed_count").notNull().default(0),
    contradictedCount: integer("contradicted_count").notNull().default(0),
    trust: real("trust").notNull(), // (prior x 10 + confirmed) / (10 + confirmed + contradicted)
    filter: jsonb("filter"), // { minMagnitude?, keywordsAny?, keywordsNone? }
    postsPerDay: real("posts_per_day").notNull().default(0),
    lastFetchAt: timestamp("last_fetch_at", { withTimezone: true }),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    addedBy: text("added_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("osint_channels_handle_uk").on(sql`lower(${t.handle})`),
    check("osint_channels_prior", sql`${t.trustPrior} >= 0 AND ${t.trustPrior} <= 1`),
  ],
);

export const osintEvents = pgTable(
  "osint_events",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    category: osintCategory("category").notNull(),
    eventType: text("event_type").notNull(),
    titleEn: text("title_en").notNull(),
    titleDe: text("title_de").notNull(),
    summaryEn: text("summary_en").notNull(),
    summaryDe: text("summary_de").notNull(),
    place: text("place"),
    country: text("country"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    precision: text("precision").notNull(), // place | country | none
    status: osintEventStatus("status").notNull().default("claim"),
    disputed: boolean("disputed").notNull().default(false),
    score: real("score").notNull().default(0),
    importance: real("importance").notNull().default(0),
    camps: osintCamp("camps")
      .array()
      .notNull()
      .default(sql`'{}'`),
    channelCount: integer("channel_count").notNull().default(0),
    firstPostAt: timestamp("first_post_at", { withTimezone: true }).notNull(),
    lastPostAt: timestamp("last_post_at", { withTimezone: true }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    confirmedBy: text("confirmed_by"), // camps | news:<id> | layer:<layer>:<key>
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("osint_events_activity").on(t.lastPostAt, t.id),
    index("osint_events_status").on(t.status, t.importance),
    index("osint_events_country").on(t.country),
    index("osint_events_confirmed").on(t.confirmedAt),
  ],
);

export const osintPosts = pgTable(
  "osint_posts",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    channelId: bigint("channel_id", { mode: "bigint" })
      .notNull()
      .references(() => osintChannels.id),
    tgPostId: bigint("tg_post_id", { mode: "bigint" }).notNull(),
    eventId: bigint("event_id", { mode: "bigint" }).references(() => osintEvents.id),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull(),
    text: text("text").notNull(),
    lang: text("lang"),
    textEn: text("text_en"),
    textDe: text("text_de"),
    views: integer("views"),
    forwardedFrom: text("forwarded_from"),
    stance: osintStance("stance").notNull(),
    relevance: real("relevance").notNull(),
    importance: real("importance").notNull(),
    place: text("place"),
    country: text("country"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    agentRunId: bigint("agent_run_id", { mode: "bigint" }).references(() => agentRuns.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("osint_posts_channel_post_uk").on(t.channelId, t.tgPostId),
    index("osint_posts_event").on(t.eventId),
    index("osint_posts_posted").on(t.postedAt),
  ],
);

export const osintCandidates = pgTable(
  "osint_candidates",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    handle: text("handle").notNull(),
    forwardCount: integer("forward_count").notNull().default(0),
    forwardedBy: jsonb("forwarded_by")
      .notNull()
      .default(sql`'{}'`),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    assessment: jsonb("assessment"),
    assessedAt: timestamp("assessed_at", { withTimezone: true }),
    status: osintCandidateStatus("status").notNull().default("pending"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("osint_candidates_handle_uk").on(sql`lower(${t.handle})`)],
);
