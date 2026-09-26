// The AI track record (spec 0019 AC-14): the model's prior for the first outcome,
// which model and prompt version wrote the rules and made the last decision, and
// how well the priors of resolved yes/no markets of the same kind scored (Brier:
// the mean squared gap between the prior and what happened; 0 is perfect, 0.25 is
// a coin flip). Pure, no I/O.

export interface AiRun {
  model: string | null;
  promptVersion: string | null;
  verdict?: string | null;
  kind?: string | null;
  at?: number | null;
}

export interface AiView {
  priorBps: number | null;
  model: string | null;
  promptVersion: string | null;
  rules: AiRun | null;
  approval: AiRun | null;
  decision: AiRun | null;
  /** Resolved yes/no markets of this kind with a prior: the prior and the winning outcome. */
  kindRecord: { prior: number; won: number }[];
}

/** The Brier score of priors (bps) against outcomes (0 = the first outcome won). */
export function brier(rows: { prior: number; won: number }[]): { n: number; score: number } | null {
  if (rows.length === 0) return null;
  const sum = rows.reduce((s, r) => s + (r.prior / 10_000 - (r.won === 0 ? 1 : 0)) ** 2, 0);
  return { n: rows.length, score: Math.round((sum / rows.length) * 1_000) / 1_000 };
}

/** "anthropic/claude-sonnet-5 · prompt 3f9a0c12" (the model's short name when routed). */
export function runLabel(r: AiRun | null): string | null {
  if (!r?.model) return null;
  return r.promptVersion ? `${r.model} · prompt ${r.promptVersion}` : r.model;
}
