-- Migration: add_processed_calendar_trips
-- Created at: 2026-12-09T13:22:00.000Z
--
-- Record SHA-256 event_uid_hash values of already-pruned/deducted calendar trips so re-planning
-- after a default-car or #tag change never deducts a previously processed historical event from
-- a different car. Contains only hashed event IDs (no addresses, titles, or coordinates).

CREATE TABLE IF NOT EXISTS "SiteProcessedCalendarTrip" (
  site_id TEXT NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
  event_uid_hash TEXT NOT NULL,
  vehicle_job_id TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, event_uid_hash, vehicle_job_id)
);

CREATE INDEX IF NOT EXISTS idx_site_processed_calendar_trip_processed_at
  ON "SiteProcessedCalendarTrip" (site_id, processed_at);

ALTER TABLE "SiteProcessedCalendarTrip" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteProcessedCalendarTrip" FROM PUBLIC;
REVOKE ALL ON "SiteProcessedCalendarTrip" FROM anon;
REVOKE ALL ON "SiteProcessedCalendarTrip" FROM authenticated;
GRANT ALL ON "SiteProcessedCalendarTrip" TO service_role;
