-- Migration: add_calendar_ev_forecast
-- Created at: 2026-12-07T16:16:27.425Z
--
-- Calendar-driven EV charging forecast, Phase 1 storage.
-- See docs/superpowers/specs/2026-12-07-calendar-ev-charging-forecast-design.md.
--
-- Apple Maps Attachment 6: no table here holds geocoded coordinates, raw addresses or route
-- geometry. Trips keep only the derived distance and kWh; locations are kept only as a salted
-- hash for the ignore list.

-- A subscribed .ics calendar. The URL is a bearer secret, so it is stored only as an AES-GCM
-- envelope (src/lib/token-crypto.ts, AAD bound to this row id) and never returned to clients.
-- created_by_user_id cascades so a departing member's calendar never outlives their account,
-- even on a shared site that survives.
CREATE TABLE IF NOT EXISTS "SiteCalendarSubscription" (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
  created_by_user_id TEXT REFERENCES "User"(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  encrypted_url TEXT NOT NULL,
  url_host TEXT NOT NULL,
  tagged_only BOOLEAN NOT NULL DEFAULT false,
  max_round_trip_miles DOUBLE PRECISION NOT NULL DEFAULT 300
    CHECK (max_round_trip_miles > 0 AND max_round_trip_miles <= 2000),
  etag TEXT,
  last_modified TEXT,
  last_fetched_at TIMESTAMPTZ,
  -- When the calendar body was last parsed; a new site-local day forces a full fetch because the
  -- 10-day window moved even if the calendar did not change.
  last_parsed_at TIMESTAMPTZ,
  last_status TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_site_calendar_subscription_site
  ON "SiteCalendarSubscription" (site_id);

-- Short-lived per-event trip forecast, replaced on every calendar sync. `excluded` is the user's
-- override and survives a re-sync by (event_uid_hash, vehicle_job_id).
CREATE TABLE IF NOT EXISTS "SiteCalendarTripForecast" (
  id BIGSERIAL PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES "SiteCalendarSubscription"(id) ON DELETE CASCADE,
  vehicle_job_id TEXT NOT NULL,
  event_uid_hash TEXT NOT NULL,
  trip_date DATE NOT NULL,
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  display_title TEXT NOT NULL CHECK (char_length(display_title) <= 60),
  -- Same salted hash as SiteIgnoredLocation, so "ignore this place" works without the address.
  location_hash TEXT NOT NULL,
  distance_miles DOUBLE PRECISION CHECK (distance_miles IS NULL OR distance_miles >= 0),
  estimated_wall_kwh DOUBLE PRECISION CHECK (estimated_wall_kwh IS NULL OR estimated_wall_kwh >= 0),
  chained_from_previous BOOLEAN NOT NULL DEFAULT false,
  excluded BOOLEAN NOT NULL DEFAULT false,
  skip_reason TEXT CHECK (skip_reason IS NULL OR skip_reason IN ('over_driving_limit', 'location_not_found')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (site_id, vehicle_job_id) REFERENCES "SiteLoadProfile"(site_id, id) ON DELETE CASCADE,
  UNIQUE (site_id, event_uid_hash, vehicle_job_id)
);

CREATE INDEX IF NOT EXISTS idx_site_calendar_trip_forecast_site_date
  ON "SiteCalendarTripForecast" (site_id, trip_date, start_at);
CREATE INDEX IF NOT EXISTS idx_site_calendar_trip_forecast_subscription
  ON "SiteCalendarTripForecast" (subscription_id);

-- Locations a site never drives to ("Office" when carpooling). Only a per-site salted hash of the
-- normalized LOCATION is kept, plus the user's own short label.
CREATE TABLE IF NOT EXISTS "SiteIgnoredLocation" (
  id BIGSERIAL PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
  normalized_location_hash TEXT NOT NULL,
  label TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, normalized_location_hash)
);

-- Estimated (v1) and measured (v2 telemetry) state of charge per EV job.
CREATE TABLE IF NOT EXISTS "VehicleSocSnapshot" (
  id BIGSERIAL PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
  vehicle_job_id TEXT NOT NULL,
  soc_pct DOUBLE PRECISION NOT NULL CHECK (soc_pct >= 0 AND soc_pct <= 100),
  source TEXT NOT NULL CHECK (source IN (
    'manual', 'detected_charge', 'estimated_drift', 'wican_webhook', 'tesla_vehicle', 'other_webhook'
  )),
  confidence TEXT NOT NULL CHECK (confidence IN ('measured', 'anchored', 'estimated')),
  recorded_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (site_id, vehicle_job_id) REFERENCES "SiteLoadProfile"(site_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_vehicle_soc_snapshot_latest
  ON "VehicleSocSnapshot" (site_id, vehicle_job_id, recorded_at DESC);

ALTER TABLE "SiteCalendarSubscription" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteCalendarSubscription" FROM PUBLIC;
REVOKE ALL ON "SiteCalendarSubscription" FROM anon;
REVOKE ALL ON "SiteCalendarSubscription" FROM authenticated;
GRANT ALL ON "SiteCalendarSubscription" TO service_role;

ALTER TABLE "SiteCalendarTripForecast" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteCalendarTripForecast" FROM PUBLIC;
REVOKE ALL ON "SiteCalendarTripForecast" FROM anon;
REVOKE ALL ON "SiteCalendarTripForecast" FROM authenticated;
GRANT ALL ON "SiteCalendarTripForecast" TO service_role;
GRANT ALL ON SEQUENCE "SiteCalendarTripForecast_id_seq" TO service_role;

ALTER TABLE "SiteIgnoredLocation" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteIgnoredLocation" FROM PUBLIC;
REVOKE ALL ON "SiteIgnoredLocation" FROM anon;
REVOKE ALL ON "SiteIgnoredLocation" FROM authenticated;
GRANT ALL ON "SiteIgnoredLocation" TO service_role;
GRANT ALL ON SEQUENCE "SiteIgnoredLocation_id_seq" TO service_role;

ALTER TABLE "VehicleSocSnapshot" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "VehicleSocSnapshot" FROM PUBLIC;
REVOKE ALL ON "VehicleSocSnapshot" FROM anon;
REVOKE ALL ON "VehicleSocSnapshot" FROM authenticated;
GRANT ALL ON "VehicleSocSnapshot" TO service_role;
GRANT ALL ON SEQUENCE "VehicleSocSnapshot_id_seq" TO service_role;
