-- Migration: add_solar_forecast_refresh_lease
-- Created at: 2026-11-28T21:00:00.000Z
--
-- Refresh lease for a site's first forecast. A site with a cached forecast
-- leases its refresh on its "SolarForecastCache" row, but before the first
-- fetch there is no row to lease (its forecast columns are NOT NULL), so
-- concurrent instances would each fetch Open-Meteo. This row is the lease in
-- that case: inserted atomically, taken over only once expired, and deleted on
-- release.

CREATE TABLE IF NOT EXISTS "SolarForecastRefreshLease" (
  site_id TEXT PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  lease_until TIMESTAMPTZ NOT NULL
);

ALTER TABLE "SolarForecastRefreshLease" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SolarForecastRefreshLease" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SolarForecastRefreshLease" TO service_role;
