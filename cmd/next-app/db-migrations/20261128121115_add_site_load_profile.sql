-- Migration: add_site_load_profile
-- Created at: 2026-11-28T18:11:15.933Z

CREATE TABLE IF NOT EXISTS "SiteLoadProfile" (
  id TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('car', 'appliance', 'custom')),
  energy_kwh DOUBLE PRECISION NOT NULL CHECK (energy_kwh > 0),
  duration_hours DOUBLE PRECISION NOT NULL CHECK (duration_hours > 0),
  car_settings JSONB,
  size TEXT CHECK (size IS NULL OR size IN ('small', 'medium', 'large')),
  action_verb TEXT,
  symbol TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_selected BOOLEAN NOT NULL DEFAULT false,
  is_last_ev BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, id),
  CHECK ((kind = 'car' AND car_settings IS NOT NULL) OR (kind <> 'car' AND car_settings IS NULL)),
  CHECK (size IS NULL OR kind = 'custom')
);

CREATE INDEX IF NOT EXISTS idx_site_load_profile_order
  ON "SiteLoadProfile" (site_id, sort_order, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_site_load_profile_selected
  ON "SiteLoadProfile" (site_id)
  WHERE is_selected = true;

CREATE UNIQUE INDEX IF NOT EXISTS idx_site_load_profile_last_ev
  ON "SiteLoadProfile" (site_id)
  WHERE is_last_ev = true;

ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS load_profiles_seeded_at TIMESTAMPTZ;

ALTER TABLE "SiteLoadProfile" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteLoadProfile" FROM PUBLIC;
REVOKE ALL ON "SiteLoadProfile" FROM anon;
REVOKE ALL ON "SiteLoadProfile" FROM authenticated;
GRANT ALL ON "SiteLoadProfile" TO service_role;
