-- Migration: add_solar_forecast_cache_and_history
-- Created at: 2026-11-28T18:04:59.125Z

-- 1. Cached corrected & raw Open-Meteo solar forecasts per site.
CREATE TABLE IF NOT EXISTS "SolarForecastCache" (
  site_id TEXT PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL DEFAULT 'open-meteo',
  fingerprint TEXT NOT NULL,
  cache_revision TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL,
  coverage_start TIMESTAMPTZ NOT NULL,
  coverage_end TIMESTAMPTZ NOT NULL,
  ac_clip_kw DOUBLE PRECISION,
  raw_intervals JSONB NOT NULL,
  corrected_intervals JSONB NOT NULL,
  correction_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  corrected_at TIMESTAMPTZ NOT NULL,
  actuals_through TIMESTAMPTZ,
  refresh_in_flight_until TIMESTAMPTZ,
  refresh_owner TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS solar_forecast_cache_due_idx
  ON "SolarForecastCache" (fetched_at)
  WHERE refresh_in_flight_until IS NULL;

ALTER TABLE "SolarForecastCache" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SolarForecastCache" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SolarForecastCache" TO service_role;

-- 2. Compact 1-row-per-local-day cohort history for 14-day correction.
CREATE TABLE IF NOT EXISTS "SolarForecastHistory" (
  site_id TEXT NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  cohort TEXT NOT NULL CHECK (cohort IN ('same_day', 'day_ahead')),
  local_day DATE NOT NULL,
  hours JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, fingerprint, cohort, local_day)
);

CREATE INDEX IF NOT EXISTS solar_forecast_history_local_day_idx
  ON "SolarForecastHistory" (local_day);

ALTER TABLE "SolarForecastHistory" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SolarForecastHistory" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SolarForecastHistory" TO service_role;

-- 3. Singleton Open-Meteo request budget & 429 deferral ledger.
CREATE TABLE IF NOT EXISTS "OpenMeteoRequestLedger" (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  deferred_until TIMESTAMPTZ,
  request_timestamps TIMESTAMPTZ[] NOT NULL DEFAULT '{}'::timestamptz[],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO "OpenMeteoRequestLedger" (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE "OpenMeteoRequestLedger" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "OpenMeteoRequestLedger" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "OpenMeteoRequestLedger" TO service_role;

-- 4. pg_cron schedules for background forecast refresh and nightly 15-day history pruning.
DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'solar-forecasts-trigger') THEN
      PERFORM cron.unschedule('solar-forecasts-trigger');
    END IF;
    PERFORM cron.schedule(
      'solar-forecasts-trigger',
      '8,38 * * * *',
      $cron$
      SELECT net.http_get(
        url := target.url,
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
        ),
        timeout_milliseconds := 65000
      )
      FROM (
        SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/solar-forecasts') AS url
        FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
      ) target
      WHERE target.url LIKE 'https://%/api/cron/solar-forecasts'
        AND NOT EXISTS (
          SELECT 1 FROM public."OpenMeteoRequestLedger"
          WHERE id = 1 AND deferred_until > now()
        )
        AND EXISTS (
          SELECT 1
          FROM public."SiteSolarLayout" l
          JOIN public."Site" s ON s.id = l.site_id
          JOIN public."User" u ON u.id = COALESCE(s.tesla_connection_user_id, s.user_id)
          LEFT JOIN public."SolarForecastCache" c ON c.site_id = l.site_id
          WHERE u.is_active = true
            AND l.latitude IS NOT NULL
            AND l.longitude IS NOT NULL
            AND (
              (
                l.manual_layout IS NOT NULL
                AND jsonb_typeof(l.manual_layout->'systems') = 'array'
                AND jsonb_array_length(l.manual_layout->'systems') > 0
              )
              OR (
                l.status = 'detected'
                AND l.result IS NOT NULL
                AND l.result->>'status' = 'detected'
                AND l.result->>'confidence' IN ('high', 'medium')
                AND jsonb_typeof(l.result->'planes') = 'array'
                AND jsonb_array_length(l.result->'planes') > 0
              )
            )
            AND (
              c.site_id IS NULL
              OR c.fetched_at < now() - interval '3 hours'
              OR c.coverage_end < now() + interval '24 hours'
            )
            AND (c.refresh_in_flight_until IS NULL OR c.refresh_in_flight_until < now())
        );
      $cron$
    );

    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'solar-forecast-history-prune') THEN
      PERFORM cron.unschedule('solar-forecast-history-prune');
    END IF;
    PERFORM cron.schedule(
      'solar-forecast-history-prune',
      '47 3 * * *',
      $cron$DELETE FROM public."SolarForecastHistory" WHERE local_day < (now() AT TIME ZONE 'UTC')::date - 15;$cron$
    );
  END IF;
END $$;
