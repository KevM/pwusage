-- Migration: add_trip_chain_override
-- Created at: 2026-12-09T13:10:00.000Z
--
-- Allow users to manually chain (stay out between stops) or unchain (return home between stops)
-- consecutive same-day calendar trips, surviving re-syncs by (event_uid_hash, vehicle_job_id).

ALTER TABLE "SiteCalendarTripForecast"
  ADD COLUMN IF NOT EXISTS chain_override BOOLEAN;
