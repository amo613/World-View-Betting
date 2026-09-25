-- Spec 0017 AC-17, AC-23: the admin's dispute decisions and escalation proposals are
-- audited like every other admin action (spec 0015 AC-11).
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'decide_dispute';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'propose_outcome';
