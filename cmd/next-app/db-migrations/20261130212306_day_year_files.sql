-- Settled site-years served to clients as gzipped day-record files in R2.
-- Design: docs/superpowers/specs/2026-11-30-day-year-files-design.md
-- A row is valid only while source_digest equals the year's current row digest
-- (computed in src/lib/history-archive/day-year-files.ts); readers check that on every read.

CREATE TABLE IF NOT EXISTS "SiteDayYearFile" (
    site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
    year integer NOT NULL CHECK (year BETWEEN 2000 AND 2200),
    bucket text NOT NULL,
    object_key text NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    bytes integer NOT NULL CHECK (bytes > 0),
    day_count integer NOT NULL CHECK (day_count >= 0),
    source_digest text NOT NULL,
    built_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (site_id, year, bucket)
);

ALTER TABLE "SiteDayYearFile" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteDayYearFile" FROM PUBLIC;
REVOKE ALL ON "SiteDayYearFile" FROM anon;
REVOKE ALL ON "SiteDayYearFile" FROM authenticated;
GRANT ALL ON "SiteDayYearFile" TO service_role;
