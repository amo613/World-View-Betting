-- Spec 0019 AC-14: the AI track record. A draft keeps the model's prior for the
-- first outcome (bps) and the version (a short hash) of the prompt that wrote it;
-- every agent run keeps its prompt version too.
ALTER TABLE market_drafts ADD COLUMN IF NOT EXISTS ai_prior_bps integer;
ALTER TABLE market_drafts ADD COLUMN IF NOT EXISTS prompt_version text;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS prompt_version text;
