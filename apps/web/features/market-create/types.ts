// The "create a market here" draft shape (spec 0005 AC-4), built from a
// clicked map event. No free text anywhere, matching the community markets
// template spirit (spec 0009): every field is a typed number the user adjusts
// within bounds, or a horizon picked from a fixed list; the sentence itself is
// generated from an admin-shaped template, never typed by the user.
import type { LayerId } from "../map/registry";

export interface NumberDraftParam {
  key: string;
  kind: "number";
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export type DraftParam = NumberDraftParam;

export interface MarketDraft {
  sourceLayerId: LayerId;
  sourceEventName: string;
  /** How the question names the subject when it differs from sourceEventName (an
   * instrument's display name, "Bitcoin" for the symbol "bitcoin"). */
  sourceLabel?: string;
  category: string;
  feedSource: string;
  metric: string;
  latitude: number;
  longitude: number;
  bindingKey?: string;
  /** Uses `{name}`, `{threshold}`, `{resolve}` placeholders; see renderTitle. */
  titleTemplate: string;
  outcomeLabels: [string, string];
  resolveHorizonSecs: number;
  horizonOptionsSecs: number[];
  params: DraftParam[];
}

/** What CreateMarketFlow hands back on submit; POST /api/markets/create validates
 * it server side and the engine publishes it (spec 0009). The creator pays nothing:
 * the market opens with the project seeded depth. */
export interface MarketDraftSubmission {
  draft: MarketDraft;
  /** The template picked when the event offers several (spec 0019 AC-11); else the draft's layer. */
  template?: string;
  horizonSecs: number;
  paramValues: Record<string, number>;
  resolveAtSecs: number;
  /** A range market's ascending boundaries (2..7, spec 0018 AC-9); absent for yes/no. */
  boundaries?: number[];
}

/** What a free form draft's creator confirms (spec 0017 AC-4): the agent's rules. */
export interface DraftRules {
  question: string;
  rulesText: string;
  outcomes: string[];
  resolveAt: number;
  tradingClosesAt: number;
  place: string | null;
}
