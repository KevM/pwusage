-- Hand-run, read-only, against PRODUCTION. NOT part of CI. Writes the day records
-- of one site for a date range in the same files and format as
-- scripts/export-dev-energy-data.sql, so scripts/load-dev-site-months.sql loads
-- them on dev, replacing overlapping day records (rollout step 2: load three
-- complete Harrison months, then run
-- `npx tsx scripts/archive-history.ts --site 2252268092126997`).
--
--   psql -X -v ON_ERROR_STOP=1 "$PROD_DATABASE_URL" \
--        -v site=2252268092126997 -v from=2026-08-01 -v to=2026-11-01 \
--        -f scripts/export-dev-site-months.sql
--
-- Variables: site = Site.id. from / to = dates or timestamps (anything Postgres
-- casts to timestamptz; a bare date means midnight in the session time zone, so
-- pass an explicit offset to cut at the site's midnight). A day record is kept
-- when from <= day_start < to (half-open): from=2026-08-01 to=2026-11-01 is
-- August to October. Output goes to dev-day-archive.csv and dev-day-summary.csv
-- in psql's working directory, overwriting them. One REPEATABLE READ snapshot,
-- so each summary matches its record's revision.
--
-- Columns come out in table order (SELECT *), as in the CI export. Export months
-- prod has not archived yet: an archived row has no payload and points at a prod
-- bucket object, which dev cannot read.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

COPY (
    SELECT a.*
    FROM public."EnergyDayArchive" a
    WHERE a.site_id = :'site'
      AND a.day_start >= (:'from')::timestamptz
      AND a.day_start < (:'to')::timestamptz
    ORDER BY a.site_id, a.day_start
) TO STDOUT WITH (FORMAT csv, HEADER true) \g dev-day-archive.csv

COPY (
    SELECT s.*
    FROM public."EnergyDaySummary" s
    JOIN public."EnergyDayArchive" a USING (site_id, day_start, revision)
    WHERE a.site_id = :'site'
      AND a.day_start >= (:'from')::timestamptz
      AND a.day_start < (:'to')::timestamptz
    ORDER BY s.site_id, s.day_start
) TO STDOUT WITH (FORMAT csv, HEADER true) \g dev-day-summary.csv

COMMIT;
