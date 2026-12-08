-- Migration: add_ev_detected_charge_dismissal
-- Created at: 2026-12-08T01:02:07.147Z
--
-- Remembers the latest dismissed EV-scale home charge detection timestamp per site so
-- dismissing a 1-tap charge confirmation prompt does not re-prompt for the same event.

CREATE TABLE IF NOT EXISTS "SiteDetectedChargeDismissal" (
  site_id TEXT PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
  charge_ended_at TIMESTAMPTZ NOT NULL,
  dismissed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE "SiteDetectedChargeDismissal" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteDetectedChargeDismissal" FROM PUBLIC;
REVOKE ALL ON "SiteDetectedChargeDismissal" FROM anon;
REVOKE ALL ON "SiteDetectedChargeDismissal" FROM authenticated;
GRANT ALL ON "SiteDetectedChargeDismissal" TO service_role;
