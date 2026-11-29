-- Migration: archive_history_cron
-- Created at: 2026-11-29T10:05:00.000Z

-- Daily history archive pass (/api/cron/archive-history): sweeps unreferenced R2 objects,
-- refetches re-authorized days, packs settled months into R2 and (when enabled) rolls years up.
-- The route is a no-op unless HISTORY_ARCHIVE_ENABLED=true and the R2 variables are set, so the
-- dev/beta copy of this job does nothing.
--
-- 10:23 UTC daily, clear of the 15-minute battery monitor (:00/:15/:30/:45) and the 09:23 backup.
-- cron.schedule upserts by job name, so re-running this migration is safe.
--
-- The target is derived from the existing restore-reserve Vault secret, so prod and the dev copy
-- each call their own deployment. If that secret ever stops ending in /api/cron/restore-reserve,
-- the WHERE clause makes the job call nothing rather than the monitor. The route allows 60
-- seconds; pg_net allows 65.
SELECT cron.schedule(
  'archive-history-trigger',
  '23 10 * * *',
  $$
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
  $$
);
