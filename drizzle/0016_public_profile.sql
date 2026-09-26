-- Spec 0019 AC-15: a user opts in to a public creator profile (/creator/{wallet})
-- and to showing their handle on the leaderboard; everyone else stays a short wallet.
ALTER TABLE users ADD COLUMN IF NOT EXISTS public_profile boolean NOT NULL DEFAULT false;
