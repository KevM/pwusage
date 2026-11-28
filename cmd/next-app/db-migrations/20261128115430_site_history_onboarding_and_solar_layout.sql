-- Migration: site_history_onboarding_and_solar_layout
-- Created at: 2026-11-28T17:54:30.000Z

CREATE TABLE IF NOT EXISTS "SiteHistoryOnboarding" (
  site_id                   TEXT PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
  status                    TEXT NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active', 'running', 'paused', 'finished')),
  pause_reason              TEXT CHECK (pause_reason IS NULL OR pause_reason IN ('reconnect_tesla', 'sign_in')),
  finish_reason             TEXT CHECK (
                              finish_reason IS NULL OR finish_reason IN (
                                'layout_found',
                                'layout_already_usable',
                                'reached_history_start',
                                'reached_one_year',
                                'no_solar_production',
                                'location_needed',
                                'detector_needs_other_action',
                                'history_unavailable'
                              )
                            ),
  checked_until             DATE NOT NULL,
  oldest_checked            DATE NOT NULL,
  history_start             DATE,
  last_assessed_checked_days INTEGER NOT NULL DEFAULT 0 CHECK (last_assessed_checked_days >= 0),
  detected_targets          TEXT[],
  sorted_checked_days       INTEGER CHECK (sorted_checked_days IS NULL OR sorted_checked_days >= 0),
  producing_days            INTEGER CHECK (producing_days IS NULL OR producing_days >= 0),
  clear_days                INTEGER CHECK (clear_days IS NULL OR clear_days >= 0),
  last_outlook              TEXT CHECK (
                              last_outlook IS NULL OR last_outlook IN ('usable', 'moreHistoryMayHelp', 'needsOtherAction')
                            ),
  days_with_data            INTEGER NOT NULL DEFAULT 0 CHECK (days_with_data >= 0),
  day_ledger_first_day      DATE,
  day_ledger_types          TEXT NOT NULL DEFAULT '',
  checkpoint_ran_at         TIMESTAMPTZ,
  checkpoint_azimuth_range_90 JSONB,
  failures                  INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
  next_attempt_at           TIMESTAMPTZ,
  wait_reason               TEXT CHECK (wait_reason IS NULL OR wait_reason IN ('retrying', 'busy', 'tesla_limited')),
  lock_id                   TEXT,
  lock_expires_at           TIMESTAMPTZ,
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (oldest_checked <= checked_until),
  CHECK (history_start IS NULL OR history_start <= checked_until),
  CHECK ((status = 'paused') = (pause_reason IS NOT NULL)),
  CHECK ((status = 'finished') = (finish_reason IS NOT NULL)),
  CHECK (status <> 'running' OR (lock_id IS NOT NULL AND lock_expires_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS site_history_onboarding_due_idx
  ON "SiteHistoryOnboarding" (next_attempt_at NULLS FIRST, updated_at)
  WHERE status IN ('active', 'running');

ALTER TABLE "SiteHistoryOnboarding" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteHistoryOnboarding" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SiteHistoryOnboarding" TO service_role;

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS tesla_history_retry_after TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS "SiteSolarLayout" (
  site_id                TEXT PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
  latitude               NUMERIC(5,2) CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude              NUMERIC(6,2) CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  location_source        TEXT CHECK (
                           location_source IS NULL OR location_source IN ('estimated', 'device', 'searched', 'map')
                         ),
  location_set_at        TIMESTAMPTZ,
  result                 JSONB,
  status                 TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'detected', 'not-enough-history', 'low-confidence', 'failed')),
  detected_at            TIMESTAMPTZ,
  attempted_at           TIMESTAMPTZ,
  detector_version       SMALLINT,
  result_latitude        NUMERIC(5,2) CHECK (result_latitude IS NULL OR (result_latitude >= -90 AND result_latitude <= 90)),
  result_longitude       NUMERIC(6,2) CHECK (result_longitude IS NULL OR (result_longitude >= -180 AND result_longitude <= 180)),
  result_location_source TEXT CHECK (
                           result_location_source IS NULL OR result_location_source IN ('estimated', 'device', 'searched', 'map')
                         ),
  manual_layout          JSONB,
  manual_set_at          TIMESTAMPTZ,
  reveal_owed            BOOLEAN NOT NULL DEFAULT false,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (latitude IS NULL) = (longitude IS NULL)
    AND (latitude IS NULL) = (location_source IS NULL)
    AND (latitude IS NULL) = (location_set_at IS NULL)
  ),
  CHECK ((result_latitude IS NULL) = (result_longitude IS NULL))
);

ALTER TABLE "SiteSolarLayout" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteSolarLayout" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SiteSolarLayout" TO service_role;

DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'onboard-history-trigger') THEN
      PERFORM cron.unschedule('onboard-history-trigger');
    END IF;
    PERFORM cron.schedule(
      'onboard-history-trigger',
      '*/5 * * * *',
      $cron$
      SELECT net.http_get(
        url := target.url,
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
        ),
        timeout_milliseconds := 65000
      )
      FROM (
        SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/onboard-history') AS url
        FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
      ) target
      WHERE target.url LIKE 'https://%/api/cron/onboard-history'
        AND EXISTS (
          SELECT 1
          FROM public."SiteHistoryOnboarding" o
          JOIN public."Site" s ON s.id = o.site_id
          JOIN public."User" u ON u.id = COALESCE(s.tesla_connection_user_id, s.user_id)
          WHERE (
            o.status = 'active'
            OR (o.status = 'running' AND o.lock_expires_at < now())
          )
            AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now())
            AND u.is_active = true
            AND NULLIF(u.refresh_token, '') IS NOT NULL
            AND u.auth_status IS DISTINCT FROM 'revoked'
            AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
            AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
            AND (u.tesla_history_retry_after IS NULL OR u.tesla_history_retry_after <= now())
        );
      $cron$
    );
  END IF;
END $$;
