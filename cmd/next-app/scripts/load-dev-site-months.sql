-- Hand-run, DEV ONLY. Loads the day records written by scripts/export-dev-site-months.sql
-- (dev-day-archive.csv and dev-day-summary.csv in psql's working directory) onto
-- the Dev database, replacing any record the dev copy already holds for the same
-- (site_id, day_start). That makes it safe over the 45-day slice the CI copy loads
-- and safe to run twice, which scripts/load-dev-energy-data.sql is not: its raw
-- \copy fails on EnergyDayArchive_pkey when the months overlap the slice.
--
--   psql -X -v ON_ERROR_STOP=1 "$DEV_DATABASE_URL" -f scripts/load-dev-site-months.sql
--
-- Run it without --single-transaction: it opens its own transaction, so a failure
-- leaves the dev copy as it was. It refuses unless the database carries the dev
-- marker (scripts/assert-dev-database.sql).
--
-- Replaced rows are deleted with triggers on, so their summaries cascade and an
-- archived row's R2 object is tombstoned for the sweep. Rows whose Site was
-- deleted, or whose summaries name a Tariff or TariffSchedule dev does not have,
-- are skipped, as load-dev-energy-data.sql drops them.
\set ON_ERROR_STOP on
\ir assert-dev-database.sql

BEGIN;

-- Staged with the dev tables' own columns; HEADER MATCH refuses an export whose
-- columns differ from them.
CREATE TEMP TABLE stage_day_archive (LIKE public."EnergyDayArchive" INCLUDING DEFAULTS) ON COMMIT DROP;
CREATE TEMP TABLE stage_day_summary (LIKE public."EnergyDaySummary" INCLUDING DEFAULTS) ON COMMIT DROP;
\copy stage_day_archive FROM 'dev-day-archive.csv' WITH (FORMAT csv, HEADER MATCH)
\copy stage_day_summary FROM 'dev-day-summary.csv' WITH (FORMAT csv, HEADER MATCH)

DELETE FROM stage_day_archive a
WHERE NOT EXISTS (SELECT 1 FROM public."Site" s WHERE s.id = a.site_id)
   OR EXISTS (SELECT 1 FROM stage_day_summary ds
              WHERE ds.site_id = a.site_id AND ds.day_start = a.day_start
                AND (NOT EXISTS (SELECT 1 FROM public."Tariff" t WHERE t.id = ds.tariff_id)
                     OR (ds.tariff_schedule_id IS NOT NULL
                         AND NOT EXISTS (SELECT 1 FROM public."TariffSchedule" ts WHERE ts.id = ds.tariff_schedule_id))));
DELETE FROM stage_day_summary ds
WHERE NOT EXISTS (SELECT 1 FROM stage_day_archive a WHERE a.site_id = ds.site_id AND a.day_start = ds.day_start);

-- Replace, never merge: the dev copy's record for a day goes, summaries with it.
DELETE FROM public."EnergyDayArchive" d
USING stage_day_archive a
WHERE d.site_id = a.site_id AND d.day_start = a.day_start;

-- Triggers paused for the insert, as in the dump's own data load.
SET LOCAL session_replication_role = replica;
INSERT INTO public."EnergyDayArchive" SELECT * FROM stage_day_archive;
INSERT INTO public."EnergyDaySummary" SELECT * FROM stage_day_summary;

COMMIT;
