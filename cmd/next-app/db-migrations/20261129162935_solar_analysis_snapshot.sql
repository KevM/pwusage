-- Migration: solar_analysis_snapshot
-- Created at: 2026-11-29T22:29:35.383Z

CREATE TABLE IF NOT EXISTS "SolarAnalysisSnapshot" (
  site_id TEXT PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_check_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_until TIMESTAMPTZ,
  revision TEXT,
  result JSONB,
  weather JSONB
);

ALTER TABLE "SolarAnalysisSnapshot" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SolarAnalysisSnapshot" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SolarAnalysisSnapshot" TO service_role;

CREATE INDEX IF NOT EXISTS solar_analysis_due_idx ON "SolarAnalysisSnapshot" (next_check_at);

DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.schedule('solar-analysis-trigger', '3,13,23,33,43,53 * * * *', $cron$
      SELECT net.http_get(
        url := target.url,
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
        ),
        timeout_milliseconds := 65000
      )
      FROM (
        SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/solar-analysis') AS url
        FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
      ) target
      WHERE target.url LIKE 'https://%/api/cron/solar-analysis'
        AND EXISTS (
          SELECT 1 FROM public."SolarAnalysisSnapshot"
          WHERE next_check_at <= now()
            AND requested_at >= now() - interval '7 days'
            AND (lease_until IS NULL OR lease_until < now())
        );
    $cron$);
  END IF;
END $$;
