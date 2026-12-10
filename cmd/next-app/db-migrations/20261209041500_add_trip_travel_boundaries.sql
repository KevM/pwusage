-- Migration: add_trip_travel_boundaries
-- Created at: 2026-12-09T04:15:00.000Z
--
-- Store travel-adjusted home departure and return timestamps on SiteCalendarTripForecast
-- so the charge planner avoids scheduling home charging while the car is en route and
-- sets departure deadlines before the outbound drive begins.
-- No coordinates, addresses, or route geometry are stored (DPLA Attachment 6).

ALTER TABLE "SiteCalendarTripForecast"
  ADD COLUMN IF NOT EXISTS depart_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS return_at TIMESTAMPTZ;
