-- Migration: solar_analysis_health_years
-- Created at: 2026-11-30T16:10:01.000Z

ALTER TABLE "SolarAnalysisSnapshot"
  ADD COLUMN IF NOT EXISTS health_years JSONB;
