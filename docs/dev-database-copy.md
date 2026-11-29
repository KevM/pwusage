# Dev Database Copy

On pull requests that change migrations, CI's **Verify Migrations (Prod -> Dev)**
job (`verify-db` in `.github/workflows/ci.yml`) overwrites the dev database with a
copy of production, runs the new migrations on it, and scrubs it. The beta site
(pwusagebeta.fm.rodeo) and the dev pg_cron jobs run against that copy.

Every table is copied in full except the energy history: the day records
(`EnergyDayArchive`, `EnergyDaySummary`). Those are cut down to a slice on the
prod side (see step 2) so that their history is never downloaded. Full energy
dumps were the largest use of production's 5 GB/month Free-plan egress, since a
full copy was downloaded only for most of it to be deleted.

## What the job does

1. **Checks the secrets** (`scripts/check-dev-database-url.sh`). It stops before any
   SQL when `DEV_DATABASE_URL` and `DATABASE_URL` point at the same Supabase
   project, or when either is missing or the dev project cannot be identified. It
   never prints either URL.
2. **Dumps production** with `supabase db dump` (schema, data, migration history).
   The data dump explicitly selects `--schema public`: only application tables
   are copied. Supabase-managed `auth` and `storage` tables stay untouched;
   protected tables such as `storage.buckets_vectors` cannot be restored by
   `postgres`. Migration history is dumped separately from `supabase_migrations`.
   The data dump skips the rows of `EnergyDayArchive` and `EnergyDaySummary`
   (`-x public.EnergyData,public.EnergyDayArchive,public.EnergyDaySummary`; raw
   `EnergyData` is listed for a production copy taken before
   `20261027120000_drop_energy_data` dropped it). Just before it,
   `scripts/export-dev-energy-data.sql`, which is read-only, writes just the rows
   dev keeps, in one REPEATABLE READ snapshot: day records and their summaries to
   `dev-day-archive.csv` and `dev-day-summary.csv`. A day record is kept when its
   day starts inside the last 45 days, for the 5 sites with the most recent live
   status refresh plus Harrison (the site used for live tests). The two cannot
   share a snapshot, so the export goes first: every `Site` and `Tariff` a record
   references then already exists when `data.sql` is taken.
3. **Restores to dev.** The first command is the dev guard
   (`scripts/assert-dev-database.sql`). Only then, in one transaction that stops
   on the first error, does it drop and recreate the `public` schema, load the
   schema and the data, and scrub them:
   `psql --single-transaction -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; …" -f schema.sql -f data.sql -f scripts/load-dev-energy-data.sql -f scripts/sanitize-dev-copy.sql`.
   Beta, iOS dev builds and the dev pg_cron jobs block on its locks until it
   commits, so they never see an empty schema or unscrubbed rows. (When the
   schema reset ran on its own, a sign-in during the restore created a `User`
   row that the data load then collided with.) A failed restore rolls back to
   the previous copy.
   `load-dev-energy-data.sql` loads the day-record files from its working
   directory, with triggers paused, as the dump's own load does, and refuses a
   CSV whose columns differ from the table (`HEADER MATCH`). It drops a whole day
   record (summaries by cascade) whose `Site` was deleted on prod between the
   export and the dump, or whose summaries name a deleted `Tariff` or
   `TariffSchedule` (those keys have no `ON DELETE` action). It then sets
   `Site.last_live_refresh_at` to 0 for sites left without day records, so beta's
   live-site crons (heal-gaps) do not re-import their history from Tesla.
4. **Runs migrations on dev**. Every table except the energy history is at full
   prod size; `EnergyDayArchive` and `EnergyDaySummary` hold only the slice. A migration that rewrites or re-indexes them is therefore not timed
   against prod's row count here. Check such migrations against prod's size
   separately.
5. **Prunes the copy** (`scripts/prune-dev-copy.sql`): deletes day records
   (summaries by cascade) older than 45 days for every site, Harrison included,
   then `VACUUM FULL`s both tables. The slice already covers only 45 days, so
   this is a safety net. A test checks that the export
   and the prune use the same interval.

## Archive objects (R2)

Settled day records move to Cloudflare R2 (`EnergyDayArchive.archive_bucket`,
`archive_object`, offset and length point into an object). The export's
`SELECT a.*` carries those pointer columns, so the copied rows still name
`pwusage-history-prod`. Dev must never read the prod bucket, so the step
**Copy Archive Objects to Dev Bucket** (`scripts/copy-dev-archive-objects.ts`)
runs after **Prune Dev Copy**:

1. Copies every distinct `archive_object` the copied rows reference in the prod
   bucket into `pwusage-history-dev` (skipping keys already there; a key that
   exists with a different size than prod fails the step, never overwritten).
   Prod is only read, with a read-only key.
2. Rewrites those rows' `archive_bucket` to the dev bucket. A prod object that a
   row references but that is missing fails the step before any row changes.
3. Sweeps the dev bucket: deletes every key no Dev row references, `dev/` keys
   (written by beta between copies) included. The rows were just replaced, so
   anything else is stale. An object swept after its pointers were attached
   leaves rows with no bytes behind (reads of those days fail), so Dev archive
   passes are hand-run only and must not overlap a CI copy.

The script refuses to run when the two buckets are the same, and the step runs
`assert-dev-database.sql` first (the script also re-checks the dev marker). Any
error fails the step, leaving a known-bad copy as with the other steps. The row
rewrite fires the tombstone trigger for the prod bucket names; dev never deletes
objects outside its own bucket, so those rows are inert.

Secrets: `R2_ACCOUNT_ID`, `R2_PROD_READ_ACCESS_KEY_ID`,
`R2_PROD_READ_SECRET_ACCESS_KEY`, `R2_DEV_ACCESS_KEY_ID`,
`R2_DEV_SECRET_ACCESS_KEY`; buckets come from `R2_PROD_BUCKET` and
`R2_DEV_BUCKET` (workflow env, `pwusage-history-prod` / `pwusage-history-dev`).
If any secret is empty the step prints a notice and exits 0 (archiving is not
enabled yet). The job runs `npm ci` for it.

### Loading complete months by hand (rollout step 2)

The 45-day slice never holds a complete month. To exercise the archive on dev,
export whole months for one site from production, read-only:

```sh
psql -X -v ON_ERROR_STOP=1 "$PROD_DATABASE_URL" \
  -v site=2252268092126997 -v from=2026-08-01 -v to=2026-11-01 \
  -f scripts/export-dev-site-months.sql
```

`from` and `to` are anything Postgres casts to `timestamptz` (a bare date is
midnight in the session time zone; give an offset to cut at site midnight), and
the range is half-open on `day_start`. It writes the same `dev-day-archive.csv`
and `dev-day-summary.csv` as the CI export. Load them from the same directory
with `scripts/load-dev-site-months.sql`, not `load-dev-energy-data.sql`, whose raw
`\copy` fails on `EnergyDayArchive_pkey` for days the 45-day slice already holds:

```sh
psql -X -v ON_ERROR_STOP=1 "$DEV_DATABASE_URL" -f scripts/load-dev-site-months.sql
```

It runs the dev guard first (refusing any database without the dev marker),
stages the CSVs, replaces the dev copy's record for each overlapping
`(site_id, day_start)` (summaries cascade; an archived row's R2 object is
tombstoned) and inserts the exported rows in one transaction, so it is safe to
run twice. Don't add `--single-transaction`. Export
months prod has not archived yet, since an archived row has no payload. With
three complete Harrison months loaded, run the archive pass on dev:
`npx tsx scripts/archive-history.ts --site 2252268092126997`. The script is not
part of CI and is not guarded, because it runs against prod.

## What the scrub changes

`scripts/sanitize-dev-copy.sql` is idempotent and skips each rule while its table
does not exist.

| Table | Rule | Why |
|---|---|---|
| `MobileLoginHandoff` | All rows deleted | Short-lived one-time login codes |
| `OAuthToken` | All rows deleted | OAuth 2.1 access and refresh tokens and integration token digests are scoped to their original environment |
| `OAuthAuthCode` | All rows deleted | Short-lived OAuth 2.1 authorization codes |
| `OAuthGrant` | All rows deleted (cascades `OAuthGrantSite`) | AI app grants and integration tokens are scoped to their original environment |
| `OAuthClient` | All rows deleted | Dynamic client registrations are scoped to their original environment |
| `TrmnlInstallation` | `refresh_token` set to NULL | Stored but never used by the app |
| `BatteryHoldActivity` | All rows deleted | Live Activity push tokens; beta must never push to copied prod registrations |
| `User` | `access_token`, `refresh_token` set to NULL; `auth_status = 'revoked'` | Tesla refresh tokens are single-use. A copied token is prod's live grant: whichever environment rotates it second presents a consumed token, failing with `invalid_grant` and risking Tesla's reuse detection revoking prod's grant. Beta logs are not sent to Axiom, so this looked like unexplained prod failures |
| `SiteUtility` | Every site except Harrison gets `next_check_at = 'infinity'` (and `ready` if it was `pending` or `running`); sites without a row get a parked one | Keeps the dev OpenEI estimate cron to Harrison, so a copy does not rerun prod's estimates and queue re-attribution across every site |

Kept on purpose: `TrmnlInstallation.access_token` (inbound-only) and `User`
emails. Beta's Tesla crons skip users without tokens; sign in on beta to give
it its own grant (it lasts until the next copy).

When a table holds new secrets, add its rule to `sanitize-dev-copy.sql` in the
same PR that creates the table.

## The dev marker

Every dev-only script starts with `assert-dev-database.sql`, which refuses to run
unless the database has the row `pwusage_env.environment = 'dev'`. It fails
closed: a missing schema, an empty table or any other value stops psql before the
next statement. The marker is created once, by hand, on the dev project. It is
never created by a migration (a test checks no migration mentions `pwusage_env`),
so migrations can never mark production as dev. It survives every copy because
the restore drops only the `public` schema.

If the dev project is ever recreated, connect to it (never production) and run:

```sql
CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment (name text PRIMARY KEY); INSERT INTO pwusage_env.environment VALUES ('dev');
```

Until then, the verify-db job fails at the guard and dev is left untouched.

## Tests

- `npm run test:dev-copy:postgres` runs `scripts/dev-copy-scripts.test.ts` against
  a disposable local PostgreSQL: the guard refuses without the marker and changes
  nothing, it stops a following file, and sanitize and prune do the right thing
  with the marker. It also covers which rows and day records the export picks,
  and how the load handles day records, deleted parents, idle sites, paused
  triggers and a column mismatch. CI runs
  it in the **Run Tests** job.
- `scripts/dev-copy-guards.test.ts` (part of `npm test`) checks that no migration
  mentions the marker, that no job other than `verify-db` references the dev-only
  scripts, that the guard runs before the `DROP SCHEMA`, that the secret check
  runs before any database step, that prune runs after the migrations, that the
  data dump excludes the three energy-history tables and the export stays read-only and unguarded
  (it runs against prod), and the project-ref check itself.
