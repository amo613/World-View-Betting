// What the market popup shows around the pool: the latest trades and the news that
// fits the question. Pure, no I/O (the routes read the rows).

export interface TradeItem {
  wallet: string;
  outcome: number;
  side: "buy" | "sell";
  /** e6 paid (buy) or received (sell). */
  amount: bigint;
  /** e6 shares. */
  shares: bigint;
  /** The traded outcome's chance after the trade, bps; null when unknown. */
  chanceAfterBps: number | null;
  txSig: string;
  at: number;
}

export interface TradeItemDto extends Omit<TradeItem, "amount" | "shares"> {
  amount: string;
  shares: string;
}

export const tradeFromDto = (d: TradeItemDto): TradeItem => ({
  ...d,
  amount: BigInt(d.amount),
  shares: BigInt(d.shares),
});

export interface NewsItem {
  id: string;
  headline: string;
  source: string | null;
  url: string;
  at: number;
  /** Jev's 0..4 threat rating (cii-v3), null until rated. */
  threat: number | null;
}

const STOP = new Set([
  "will",
  "would",
  "before",
  "after",
  "than",
  "more",
  "less",
  "with",
  "from",
  "this",
  "that",
  "over",
  "under",
  "above",
  "below",
  "least",
  "most",
  "close",
  "closes",
  "reach",
  "during",
  "within",
  "between",
  "again",
  "their",
  "there",
  "which",
  "what",
  "when",
  "where",
  "does",
  "have",
  "about",
  "into",
  "times",
  "market",
  "january",
  "february",
  "march",
  "april",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
]);

/** The words of a question that can match a headline: 4+ letters, no filler, no years. */
export function keywords(question: string): string[] {
  const words = question
    .toLowerCase()
    .replace(/[’']s\b/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)];
}

/** How many of the question's keywords a headline carries (a word counts on its stem). */
export function relevance(words: string[], headline: string): number {
  const h = headline.toLowerCase();
  return words.filter((w) => h.includes(w.length > 5 ? w.slice(0, w.length - 1) : w)).length;
}

/** The headlines that fit best, most keywords first, then the newest. */
export function rankRelated(question: string, items: NewsItem[], limit = 6): NewsItem[] {
  const words = keywords(question);
  return items
    .map((n) => ({ n, score: relevance(words, n.headline) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.n.at - a.n.at)
    .slice(0, limit)
    .map((x) => x.n);
}
