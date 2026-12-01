-- Migration: solar_analysis_savings_cycles
-- Created at: 2026-12-01T19:09:11.353Z
-- No new table: a column on "SolarAnalysisSnapshot", which already has RLS.

-- Per-billing-cycle Savings results, reused while a cycle's days, prices and battery carry are unchanged.
-- Read only when a refresh recomputes (not by the claim). See
-- docs/superpowers/specs/2026-12-01-solar-analysis-checkpoints-design.md.
ALTER TABLE "SolarAnalysisSnapshot"
  ADD COLUMN IF NOT EXISTS savings_cycles JSONB;
