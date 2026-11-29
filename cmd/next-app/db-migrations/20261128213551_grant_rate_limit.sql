-- Migration: grant_rate_limit
-- Created at: 2026-11-29T03:35:51.355Z
--
-- Fixed-window request counter per OAuth grant, shared across app instances.
-- At most one row per grant; rows go with their grant.

CREATE TABLE IF NOT EXISTS "GrantRateLimit" (
    grant_id uuid PRIMARY KEY REFERENCES "OAuthGrant"(id) ON DELETE CASCADE,
    window_start timestamptz NOT NULL,
    count integer NOT NULL
);

ALTER TABLE "GrantRateLimit" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "GrantRateLimit" FROM PUBLIC;
REVOKE ALL ON "GrantRateLimit" FROM anon;
REVOKE ALL ON "GrantRateLimit" FROM authenticated;
GRANT ALL ON "GrantRateLimit" TO service_role;
