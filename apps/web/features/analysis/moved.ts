// "The market moved before the news" (spec 0019 AC-28), pure: the market's big
// chance moves (10 points or more within an hour), and for each the first related
// headline around it. A move that came at least 30 minutes before any related
// headline, with none in the 6 hours before it, moved before the news.

export interface Tick {
  t: number;
  /** Outcome 0's chance in bps after a trade. */
  bps: number;
}

export interface Move {
  at: number;
  from: number;
  to: number;
}

export interface Lead {
  move: Move;
  /** The first related headline after the move, if any. */
  newsAt: number | null;
  headline: string | null;
  leadMinutes: number | null;
}

const HOUR = 3_600;
export const MIN_MOVE_BPS = 1_000;
export const MIN_LEAD_SECS = 30 * 60;
const QUIET_BEFORE_SECS = 6 * HOUR;

/** Moves of at least MIN_MOVE_BPS within an hour, one per burst (the first tick
 * that completes it), in time order. */
export function bigMoves(ticks: Tick[]): Move[] {
  const out: Move[] = [];
  let from = 0;
  for (let i = 1; i < ticks.length; i++) {
    while (ticks[i]!.t - ticks[from]!.t > HOUR) from++;
    const window = ticks.slice(from, i + 1);
    const base = window[0]!;
    const now = ticks[i]!;
    if (Math.abs(now.bps - base.bps) >= MIN_MOVE_BPS) {
      out.push({ at: now.t, from: base.bps, to: now.bps });
      from = i; // the next move starts from here
    }
  }
  return out;
}

/** For each move: the first related headline after it, and whether the move led. */
export function leads(moves: Move[], news: { at: number; headline: string }[]): Lead[] {
  const sorted = [...news].sort((a, b) => a.at - b.at);
  return moves.map((move) => {
    const before = sorted.some((n) => n.at <= move.at && n.at > move.at - QUIET_BEFORE_SECS);
    const after = sorted.find((n) => n.at > move.at);
    const lead = after && !before ? after.at - move.at : null;
    return {
      move,
      newsAt: after?.at ?? null,
      headline: after?.headline ?? null,
      leadMinutes: lead !== null && lead >= MIN_LEAD_SECS ? Math.round(lead / 60) : null,
    };
  });
}
