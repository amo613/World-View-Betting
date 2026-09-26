-- Spec 0019 AC-28: the analysis snapshots (keyword spikes, anomalies, convergence),
-- rewritten every 30 minutes by the engine.
CREATE TABLE IF NOT EXISTS analysis_snapshots (
  kind text PRIMARY KEY,
  body jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now()
);
