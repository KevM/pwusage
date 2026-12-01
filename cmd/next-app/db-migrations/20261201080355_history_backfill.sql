-- Migration: history_backfill
-- Created at: 2026-12-01T14:03:55.712Z
-- Design: docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md

-- Per-site progress of the walk back to install (/api/cron/backfill-history).
-- checked_from is a site-local date: the walk has been through every day from it up to started_from (where
-- it began). Days a failing slice was skipped past stay unverified; revisits counts the times the walk went
-- back to started_from to retry them. finished_at is set once the walk reached the site's history start (or
-- 60 days Tesla answered empty below the oldest data) with nothing left to retry.
CREATE TABLE IF NOT EXISTS "SiteHistoryBackfill" (
    site_id text PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
    checked_from date NOT NULL,
    started_from date,
    finished_at timestamptz,
    next_attempt_at timestamptz,
    failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
    revisits integer NOT NULL DEFAULT 0 CHECK (revisits >= 0),
    last_run_at timestamptz,
    last_outcome text
);

ALTER TABLE "SiteHistoryBackfill" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteHistoryBackfill" FROM PUBLIC;
REVOKE ALL ON "SiteHistoryBackfill" FROM anon;
REVOKE ALL ON "SiteHistoryBackfill" FROM authenticated;
GRANT ALL ON "SiteHistoryBackfill" TO service_role;

-- The schedules need pg_cron/pg_net and the Vault secrets, which only Supabase has.
DO $$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN RETURN; END IF;

  -- Every 10 minutes at :04, clear of the 5-minute jobs (:00/:05, :02/:07) and the solar forecasts (:08/:38).
  -- The route is a no-op unless HISTORY_BACKFILL_ENABLED=true, the archive is enabled and the database is
  -- not dev-marked, so the dev/beta copy of this job does nothing. Target derived as in
  -- 20261129100500_archive_history_cron.sql.
  PERFORM cron.schedule(
    'backfill-history-trigger',
    '4-59/10 * * * *',
    $cron$
    SELECT net.http_get(
      url := target.url,
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
      ),
      timeout_milliseconds := 65000
    )
    FROM (
      SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/backfill-history') AS url
      FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
    ) target
    WHERE target.url LIKE 'https://%/api/cron/backfill-history';
    $cron$
  );

  -- The archive pass drains backfilled months into R2: hourly instead of daily, at :43 so it stays clear of
  -- the 09:23 backup and the 5-minute jobs.
  PERFORM cron.schedule(
    'archive-history-trigger',
    '43 * * * *',
    $cron$
    SELECT net.http_get(
      url := target.url,
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
      ),
      timeout_milliseconds := 65000
    )
    FROM (
      SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/archive-history') AS url
      FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
    ) target
    WHERE target.url LIKE 'https://%/api/cron/archive-history';
    $cron$
  );
END $$;
