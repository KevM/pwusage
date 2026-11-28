-- Migration: gate_solar_forecasts_on_consumer_activity
-- Created at: 2026-11-28T19:59:39.000Z
--
-- Avoids running background Open-Meteo solar forecast refreshes and Postgres
-- reads for sites that do not consume web forecasts (e.g., TRMNL-only,
-- iOS-only, or inactive web sites).

ALTER TABLE "SiteSolarLayout"
  ADD COLUMN IF NOT EXISTS last_forecast_requested_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS site_solar_layout_forecast_demand_idx
  ON "SiteSolarLayout" (last_forecast_requested_at)
  WHERE last_forecast_requested_at IS NOT NULL;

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
            AND l.last_forecast_requested_at >= now() - interval '7 days'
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
              OR c.fetched_at < now() - interval '6 hours'
              OR c.coverage_end < now() + interval '24 hours'
            )
            AND (c.refresh_in_flight_until IS NULL OR c.refresh_in_flight_until < now())
        );
      $cron$
    );
  END IF;
END $$;
