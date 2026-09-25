-- Spec 0017 AC-4: a free form draft waits for its creator's confirmation once the
-- agent has written its rules (pending -> rules_ready -> pending -> approved or rejected).
ALTER TYPE draft_status ADD VALUE IF NOT EXISTS 'rules_ready';
