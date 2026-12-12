-- Migration: solar_health_month
-- Created at: 2026-12-12

-- Solar Health by site-local month, recorded by the solar-analysis refresh (recordSolarHealthMonths
-- in src/lib/solar-analysis-repo.ts) when a month completes. factor and clear_days come from the
-- result's trend.months, which covers the whole stored history, so the first write fills past
-- months too. score_vs_new and aging_percent_per_year are the overall result as of the month that
-- was the latest completed one when it was recorded; older months keep theirs, so the table builds
-- a history of monthly checkpoints from 2026-12 on. Nothing reads it yet.

CREATE TABLE IF NOT EXISTS "SolarHealthMonth" (
  site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  factor double precision NOT NULL,
  clear_days integer NOT NULL,
  score_vs_new double precision,
  aging_percent_per_year double precision,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, month)
);

ALTER TABLE "SolarHealthMonth" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SolarHealthMonth" FROM PUBLIC;
REVOKE ALL ON "SolarHealthMonth" FROM anon;
REVOKE ALL ON "SolarHealthMonth" FROM authenticated;
GRANT ALL ON "SolarHealthMonth" TO service_role;
