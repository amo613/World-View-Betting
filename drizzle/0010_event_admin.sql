-- Spec 0017 AC-3: the admin creates and corrects scheduled events (a speech the agent
-- announced, a moved start, a cancellation), audited like every admin action.
ALTER TYPE moderation_target ADD VALUE IF NOT EXISTS 'event';
--> statement-breakpoint
ALTER TYPE moderation_action ADD VALUE IF NOT EXISTS 'event_change';
