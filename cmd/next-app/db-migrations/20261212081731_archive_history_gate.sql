-- Migration: archive_history_gate
-- Created at: 2026-12-12T14:17:31.842Z

-- The history archive pass (/api/cron/archive-history) called the app every hour, though it
-- has real work only after a month settles (14 days after it ends), after a backfill fills
-- old months, after a re-login or when a tombstone falls due (90 days). In Dec 2026 it did
-- no work from Dec 9 on and still made 24 calls a day (about 2.7 s each).
--
-- Now the hourly job calls the app only when archive_history_due() says so:
--   1. "ArchiveHistorySchedule".next_run_at has passed. The route sets it after each pass:
--      now when the pass did work or stopped early (the next hour continues: year roll-ups,
--      year day files and compaction follow archived months), otherwise in 23 hours. So the
--      route still runs at least once a day and picks up anything the checks below miss,
--      such as a year day file whose rows changed.
--   2. A settled month still holds inline payloads (findArchiveCandidates, archive-month.ts).
--   3. A day given up for lack of a token can be refetched after a re-login
--      (findReauthRefetchDays, heal-before-archive.ts).
--   4. A tombstone is due (sweepTombstones, sweep-tombstones.ts; TOMBSTONE_DELAY_DAYS = 90).
-- Checks 2-4 copy the queries in those files, reading the connection account as COALESCE like
-- the other gates; archive-schedule.postgres.test.ts keeps them in step. A missing schedule row
-- also counts as due.

CREATE TABLE IF NOT EXISTS "ArchiveHistorySchedule" (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  next_run_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE "ArchiveHistorySchedule" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "ArchiveHistorySchedule" FROM PUBLIC;
REVOKE ALL ON "ArchiveHistorySchedule" FROM anon;
REVOKE ALL ON "ArchiveHistorySchedule" FROM authenticated;
GRANT ALL ON "ArchiveHistorySchedule" TO service_role;
INSERT INTO "ArchiveHistorySchedule" (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.archive_history_due(at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT NOT EXISTS (SELECT 1 FROM "ArchiveHistorySchedule" WHERE next_run_at > at)
    OR EXISTS (
      SELECT 1
      FROM "EnergyDayArchive" a
      JOIN "Site" s ON s.id = a.site_id
      WHERE a.payload IS NOT NULL
        AND a.payload_checksum_bin IS NOT NULL
        AND a.status IS DISTINCT FROM 'empty'
        AND ((date_trunc('month', a.day_start AT TIME ZONE s.timezone) + interval '1 month') AT TIME ZONE s.timezone)
            <= date_trunc('day', (at - interval '14 days') AT TIME ZONE s.timezone) AT TIME ZONE s.timezone
    )
    OR EXISTS (
      SELECT 1
      FROM "ArchiveHealAttempt" h
      JOIN "Site" s ON s.id = h.site_id
      LEFT JOIN "User" u ON u.id = COALESCE(s.tesla_connection_user_id, s.user_id)
      LEFT JOIN "EnergyDayArchive" a ON a.site_id = h.site_id AND a.day_start = h.day_start
      WHERE h.reason = 'no_token'
        AND GREATEST(u.auth_restored_at, s.connection_restored_at) > h.attempted_at
        AND (a.day_start IS NULL OR a.status IN ('open', 'gapped'))
        AND EXISTS (
          SELECT 1 FROM "EnergyDayArchive" m
          WHERE m.site_id = h.site_id AND m.archive_object IS NOT NULL
            AND date_trunc('month', m.day_start AT TIME ZONE s.timezone) = date_trunc('month', h.day_start AT TIME ZONE s.timezone)
        )
    )
    OR EXISTS (
      SELECT 1 FROM "ArchiveObjectTombstone" t
      WHERE t.delete_now OR t.unreferenced_at < at - interval '90 days'
    );
$fn$;
REVOKE ALL ON FUNCTION public.archive_history_due(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.archive_history_due(timestamptz) FROM anon;
REVOKE ALL ON FUNCTION public.archive_history_due(timestamptz) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.archive_history_due(timestamptz) TO service_role;

-- The schedules need pg_cron/pg_net and the Vault secrets, which only Supabase has.
-- Same schedule (hourly at :43) and target as 20261201080355_history_backfill.sql.
DO $$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN RETURN; END IF;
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
    WHERE target.url LIKE 'https://%/api/cron/archive-history'
      AND public.archive_history_due();
    $cron$
  );
END $$;
