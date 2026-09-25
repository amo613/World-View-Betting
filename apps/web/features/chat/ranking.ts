// The "for you" ranker (spec 0013 AC-8): a transparent, versioned weighted
// score over recency, affinity, impact, and velocity, filtered for per
// category and per source diversity, deduped, and capped. Mirrors the shape
// of the engine reference at `apps/engine/src/social/mod.rs` (recency as
// exponential half-life decay, impact/velocity log-damped) but adds the
// affinity term and the per-category cap the spec's ranker calls for; kept
// pure so the formula and the diversity filter are unit tested without a
// server. The engine module is the reference, not imported (Rust vs TS).
import type { FeedSource } from "./types";

export interface FeedCandidate {
  id: string;
  marketId: string;
  source: FeedSource;
  category: string | null;
  createdAt: number; // unix seconds
  /** 0..1: held or traded, or a category/region match (spec 0013 candidate gen). */
  affinity: number;
  /** Trade size or market volume, in display units (log-damped in scoring). */
  impact: number;
  /** Recent trade rate for the market (log-damped in scoring). */
  velocity: number;
  /** Drop this candidate before ranking: a hidden message or a banned author's item. */
  excluded?: boolean;
}

export interface RankWeights {
  version: string;
  recency: number;
  affinity: number;
  impact: number;
  velocity: number;
  halfLifeSecs: number;
}

/** `FEED_CONFIG_VERSION` (spec 0013): the committed v1 ranker weights. */
export const FEED_WEIGHTS_V1: RankWeights = {
  version: "foryou-v1",
  recency: 1.0,
  affinity: 1.2,
  impact: 0.6,
  velocity: 0.8,
  halfLifeSecs: 6 * 3_600,
};

export interface RankLimits {
  maxItems: number;
  maxPerCategory: number;
  maxPerSource: number;
}

/** `FEED_MAX_ITEMS`, `FEED_MAX_PER_CATEGORY`, `FEED_MAX_PER_SOURCE` defaults. */
export const DEFAULT_RANK_LIMITS: RankLimits = {
  maxItems: 30,
  maxPerCategory: 8,
  maxPerSource: 12,
};

/** Score one candidate: recency decays exponentially by half-life, affinity is
 * a direct weighted 0..1 term, impact and velocity are log-damped so one huge
 * trade cannot dominate the whole feed. */
export function scoreCandidate(
  candidate: FeedCandidate,
  weights: RankWeights,
  nowSecs: number,
): number {
  const age = Math.max(0, nowSecs - candidate.createdAt);
  const recency = Math.pow(0.5, age / weights.halfLifeSecs);
  const impact = Math.log(candidate.impact + 1);
  const velocity = Math.log(candidate.velocity + 1);
  return (
    weights.recency * recency +
    weights.affinity * candidate.affinity +
    weights.impact * impact +
    weights.velocity * velocity
  );
}

/** Rank candidates for the "for you" feed: highest score first (ties broken by
 * id for a stable order), diversity capped per category and per source,
 * deduped by id, capped at `limits.maxItems`. Returns ranked candidate ids,
 * like the engine reference's `rank_for_you`. */
export function rankForYou(
  candidates: readonly FeedCandidate[],
  weights: RankWeights,
  nowSecs: number,
  limits: RankLimits,
): string[] {
  const scored = candidates
    .filter((c) => !c.excluded)
    .map((c) => ({ c, score: scoreCandidate(c, weights, nowSecs) }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.c.id.localeCompare(b.c.id)));

  const perCategory = new Map<string, number>();
  const perSource = new Map<FeedSource, number>();
  const seen = new Set<string>();
  const out: string[] = [];

  for (const { c } of scored) {
    if (seen.has(c.id)) continue; // dedup
    const categoryKey = c.category ?? "__uncategorized__";
    const categoryCount = perCategory.get(categoryKey) ?? 0;
    const sourceCount = perSource.get(c.source) ?? 0;
    if (categoryCount >= limits.maxPerCategory) continue;
    if (sourceCount >= limits.maxPerSource) continue;

    perCategory.set(categoryKey, categoryCount + 1);
    perSource.set(c.source, sourceCount + 1);
    seen.add(c.id);
    out.push(c.id);
    if (out.length >= limits.maxItems) break;
  }
  return out;
}

/** `TICKER_LARGE_TRADE_MIN` default (display USD): the global ticker's floor
 * for a trade to count as "large" (spec 0013 AC-7). */
export const TICKER_LARGE_TRADE_MIN_USD = 500;
