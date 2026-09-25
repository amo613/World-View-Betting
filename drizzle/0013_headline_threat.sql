-- cii-v3: Jev's threat rating of a headline (0..4) for the instability index; null
-- until rated (engine layers/threat.rs).
ALTER TABLE "news_items" ADD COLUMN IF NOT EXISTS "threat" real;
