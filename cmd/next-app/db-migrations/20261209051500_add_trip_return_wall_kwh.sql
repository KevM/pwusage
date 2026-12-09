-- Migration: add_trip_return_wall_kwh
-- Created at: 2026-12-09T05:15:00.000Z
--
-- Store the derived return-leg wall kWh (0 for non-final chained stops) alongside
-- estimated_wall_kwh so mid-trip manual/measured SoC anchors deduct only the actual
-- remaining return leg rather than halving inbound-only chained stops.
-- No coordinates, addresses, or route geometry are stored (DPLA Attachment 6).

ALTER TABLE "SiteCalendarTripForecast"
  ADD COLUMN IF NOT EXISTS return_wall_kwh DOUBLE PRECISION
  CHECK (return_wall_kwh IS NULL OR return_wall_kwh >= 0);
