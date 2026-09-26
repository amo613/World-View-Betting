-- Spec 0019 AC-26: breaking events (a quake from M6, a GDACS orange or red alert, a
-- country wide outage, a strong Kp) become factory seeds of their own source.
ALTER TYPE topic_seed_source ADD VALUE IF NOT EXISTS 'breaking';
