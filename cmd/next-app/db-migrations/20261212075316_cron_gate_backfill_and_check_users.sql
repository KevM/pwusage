-- Migration: cron_gate_backfill_and_check_users
-- Created at: 2026-12-12

-- The schedules need pg_cron/pg_net and the Vault secrets, which only Supabase has.
DO $$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN RETURN; END IF;

  -- 1. History backfill calls the app only when a site is due. Until now it called every
  -- 10 minutes (144 times a day) though most passes found nothing: after the first walks
  -- finished, every unfinished site belonged to an account that must reconnect Tesla, so
  -- each pass logged `no-tokens` and waited a day. The gate is findSites' (backfill-history.ts)
  -- selection, with the connection account read as COALESCE like the other gates. It skips
  -- the route's size, backlog and dev checks, which stay in the route. Schedule and target
  -- unchanged from 20261201080355_history_backfill.sql.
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
    WHERE target.url LIKE 'https://%/api/cron/backfill-history'
      AND EXISTS (
        SELECT 1
        FROM public."Site" s
        JOIN public."User" u ON u.id = COALESCE(s.tesla_connection_user_id, s.user_id)
        LEFT JOIN public."SiteHistoryBackfill" b ON b.site_id = s.id
        WHERE s.timezone IS NOT NULL
          AND b.finished_at IS NULL
          AND (b.next_attempt_at IS NULL OR b.next_attempt_at <= now())
          AND u.is_active = true
          AND NULLIF(u.refresh_token, '') IS NOT NULL
          AND u.auth_status IS DISTINCT FROM 'revoked'
          AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
          AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
          AND (u.tesla_history_retry_after IS NULL OR u.tesla_history_retry_after <= now())
          AND EXISTS (SELECT 1 FROM public."EnergyDayArchive" a WHERE a.site_id = s.id AND a.status IS DISTINCT FROM 'empty')
          AND (EXISTS (SELECT 1 FROM public."TariffEffectivePeriod" p WHERE p.site_id = s.id)
               OR EXISTS (SELECT 1 FROM public."Tariff" t WHERE t.site_id = s.id AND t.is_current))
      );
    $cron$
  );

  -- 2. The daily account check moves from vercel.json to pg_cron, so every schedule lives in
  -- one place, runs on time (Vercel Hobby fired "0 8" anywhere in the hour) and leaves its
  -- response in net._http_response like the others. It is not gated: it checks every account.
  -- At :21, clear of the 5-minute jobs and the :2x/:4x jobs. Vercel's cron only ran against
  -- production; on the dev copy the route returns without checking (isDevDatabase), since
  -- the copy's scrubbed accounts would otherwise be rewritten every day.
  PERFORM cron.schedule(
    'check-users-trigger',
    '21 8 * * *',
    $cron$
    SELECT net.http_get(
      url := target.url,
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
      ),
      timeout_milliseconds := 65000
    )
    FROM (
      SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/check-users') AS url
      FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
    ) target
    WHERE target.url LIKE 'https://%/api/cron/check-users';
    $cron$
  );
END $$;
