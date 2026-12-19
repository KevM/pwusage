# Dev Database Copy

On pull requests that change migrations, CI's **Verify Migrations (Prod -> Dev)**
job (`verify-db` in `.github/workflows/ci.yml`) overwrites the dev database with a
copy of production, runs the new migrations on it, and scrubs it. The beta site
(pwusagebeta.fm.rodeo) and the dev pg_cron jobs run against that copy.

Every `public` table is copied in full, energy history included: all day records
(`EnergyDayArchive`) and their summaries (`EnergyDaySummary`) for every site, so
Dev can exercise ROI, the solar detector and multi-year reads. Until 2026-11-30
the copy took only a 45-day slice, because full energy dumps were the largest use
of production's 5 GB/month Free-plan egress. Since payloads moved to R2 (see
[Archive objects](#archive-objects-r2)) the two tables are about 16 MB on prod
(7,433 day records, 95% of them only R2 pointers, and 19,849 summary rows), so
the slice no longer paid for its export, load and prune scripts.

### Size and quota

Measured on 2026-11-30: Prod 79 MB (`EnergyDayArchive` 10 MB, `EnergyDaySummary`
6 MB), Dev 45 MB with the slice (the two tables under 1 MB). With full history Dev
should land near 60 MB, about 140 MB of the 500 MB quota shared by both projects.
The tables grow by roughly 15 MB a year at today's site count, in each project.
The **Report Dev DB Size** step prints Dev's size after every copy. Each copy
downloads about 16 MB more from prod than the slice did (~0.5 GB/month at 30
copies), well inside the 5 GB egress allowance. If either budget gets tight,
reintroduce a slice in the dump step rather than pruning after the restore.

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
   The data dump skips only raw `EnergyData` (listed for a production copy taken
   before `20261027120000_drop_energy_data` dropped it) and `TrmnlManageHandoff`.
   Day records and summaries come in the same dump, so they share one snapshot
   with every `Site`, `Tariff` and `TariffSchedule` they reference.
3. **Restores to dev.** The first command is the dev guard
   (`scripts/assert-dev-database.sql`). Only then, in one transaction that stops
   on the first error, does it drop and recreate the `public` schema, load the
   schema and the data, and scrub them:
   `psql --single-transaction -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; …" -f schema.sql -f data.sql -f scripts/sanitize-dev-copy.sql`.
   Beta, iOS dev builds and the dev pg_cron jobs block on its locks until it
   commits, so they never see an empty schema or unscrubbed rows. (When the
   schema reset ran on its own, a sign-in during the restore created a `User`
   row that the data load then collided with.) A failed restore rolls back to
   the previous copy.
4. **Runs migrations on dev**, against every table at prod's size, so a migration
   that rewrites or re-indexes the day tables is timed against prod's row count.
5. **Reports Dev's size** (database, day records, summaries) in the job log.
6. **Copies archive objects** into the dev bucket (next section).

## Archive objects (R2)

Settled day records move to Cloudflare R2 (`EnergyDayArchive.archive_bucket`,
`archive_object`, offset and length point into an object). The export's
`SELECT a.*` carries those pointer columns, so the copied rows still name
`pwusage-history-prod`. Dev must never read the prod bucket, so the step
**Copy Archive Objects to Dev Bucket** (`scripts/copy-dev-archive-objects.ts`)
runs after the migrations:

1. Copies every distinct `archive_object` the copied rows reference in the prod
   bucket into `pwusage-history-dev` (skipping keys already there; a key that
   exists with a different size than prod fails the step, never overwritten).
   Prod is only read, with a read-only key.
2. Rewrites those rows' `archive_bucket` to the dev bucket. A prod object that a
   row references but that is missing fails the step before any row changes.
3. Deletes every `ArchiveObjectTombstone` row that names a bucket other than the
   dev bucket. The repoint fires the tombstone trigger for each old prod-bucket
   name, and the scrub already removed prod's own queue.
4. Copies settled-year day files (once the `SiteDayYearFile` table exists). For
   each row naming the prod bucket it copies the object to `dev/{key}` in the dev
   bucket. Dev's key prefix is `dev/`, and the manifest route
   (`/api/site/[id]/days/years`) only signs keys under `dev/v1/{siteId}/days/`.
   Already-present keys are skipped, and a size mismatch fails the step. It then
   repoints the row to the dev bucket and key, replacing any Dev row for the same
   site-year. Keys are content-addressed, so the bytes are identical and the row's
   digest stays valid. A row whose prod object is gone is deleted, not left
   dangling. Counted as `yearFilesCopied`, `yearFilesAlreadyPresent`,
   `yearFileRowsRewritten` and `yearFileRowsDropped`. Dev only has year files
   once Prod's archive cron has built them.
5. Sweeps the dev bucket: deletes every key no Dev row references, `dev/` keys
   (written by beta between copies) included. References are day-record
   pointers and, once the `SiteDayYearFile` table exists, settled-year day files
   in the dev bucket, including the ones step 4 just repointed. The rows were just
   replaced, so anything else is stale. An object swept after its pointers were attached
   leaves rows with no bytes behind (reads of those days fail), so Dev archive
   passes are hand-run only and must not overlap a CI copy.

The script refuses to run when the two buckets are the same, and the step runs
`assert-dev-database.sql` first (the script also re-checks the dev marker). Any
error fails the step, leaving a known-bad copy as with the other steps.

With full history the first copy after this change puts every prod object in the
dev bucket (210 objects, about 12 MB on 2026-11-30); later copies only `HEAD`
objects already there and copy new ones (year roll-ups, new months). R2 has no
egress fees, and this is far inside the free tier's storage and operations.

Why copy, not share: the alternatives were giving Dev (beta, iOS dev builds, the
dev crons) a read-only key to the prod bucket, or inlining payloads during the
copy. A prod key in beta's environment would put prod's history one
misconfiguration away from code under review, and Dev's archive pass and sweep
would then be one guard away from prod objects. Inlining would add about 12 MB
of payload to Dev's share of the quota and to each copy's prod egress, and Dev
would stop exercising the R2 read path. Copying keeps prod read-only (the read
key lives only in CI's secrets) and Dev reading its own bucket.

What stops Dev from changing prod's bucket:

- Credentials: each environment has its own R2 token. The prod token in CI is
  read-only, and only `copy-dev-archive-objects.ts` gets it; Dev's app token
  (Vercel Preview) should be scoped to `pwusage-history-dev` alone.
- `assertBucketMatchesDatabase` (`src/lib/history-archive/bucket-guard.ts`) runs
  before every archive pass, roll-up and post-delete sweep. A dev-marked database
  refuses any bucket but `R2_DEV_BUCKET`, any key prefix but `dev/`, and the prod
  bucket by name (`R2_PROD_BUCKET`, default `pwusage-history-prod`) even if
  `R2_DEV_BUCKET` is mis-set to it.
- `sweepTombstones` and `purgeSiteObjects` only touch the store's own bucket, and
  the payload resolver refuses a row whose `archive_bucket` is not the
  configured one, so reads never reach across.
- The scrub and the copy step delete every tombstone naming the prod bucket, so
  nothing on Dev queues a prod object for deletion.

Secrets: `R2_ACCOUNT_ID`, `R2_PROD_READ_ACCESS_KEY_ID`,
`R2_PROD_READ_SECRET_ACCESS_KEY`, `R2_DEV_ACCESS_KEY_ID`,
`R2_DEV_SECRET_ACCESS_KEY`; buckets come from `R2_PROD_BUCKET` and
`R2_DEV_BUCKET` (workflow env, `pwusage-history-prod` / `pwusage-history-dev`).
If any secret is empty the step prints a notice and exits 0. The job runs
`npm ci` for it.

## What the scrub changes

`scripts/sanitize-dev-copy.sql` is idempotent and skips each rule while its table
does not exist.

| Table | Rule | Why |
|---|---|---|
| `EmailChallenge`, `WebAuthnChallenge`, `Passkey`, `AuthRateLimit` | All rows deleted | Beta starts with its own sign-in challenges, passkeys and rate limits |
| `MobileLoginHandoff` | All rows deleted | Short-lived one-time login codes |
| `OAuthToken` | All rows deleted | OAuth 2.1 access and refresh tokens and integration token digests are scoped to their original environment |
| `OAuthAuthCode` | All rows deleted | Short-lived OAuth 2.1 authorization codes |
| `OAuthGrant` | All rows deleted (cascades `OAuthGrantSite`) | AI app grants and integration tokens are scoped to their original environment |
| `OAuthClient` | All rows deleted | Dynamic client registrations are scoped to their original environment |
| `TrmnlInstallation` | `access_token` and `refresh_token` set to NULL | Production installation credentials must not authenticate against Dev |
| `ArchiveObjectTombstone` | All rows deleted | Prod's R2 deletion queue; nothing on Dev may name a prod object for deletion |
| `BatteryHoldActivity` | All rows deleted | Live Activity push tokens; beta must never push to copied prod registrations |
| `SiteCalendarSubscription` | All rows deleted (cascades `SiteCalendarTripForecast`) | The encrypted `.ics` URL is a bearer secret for a prod user's calendar |
| `User` | `access_token`, `refresh_token` set to NULL; `auth_status = 'revoked'` | Tesla refresh tokens are single-use. A copied token is prod's live grant: whichever environment rotates it second presents a consumed token, failing with `invalid_grant` and risking Tesla's reuse detection revoking prod's grant. Beta logs are not sent to Axiom, so this looked like unexplained prod failures |
| `SiteUtility` | Every site except Oakridge gets `next_check_at = 'infinity'` (and `ready` if it was `pending` or `running`); sites without a row get a parked one | Keeps the dev OpenEI estimate cron to Oakridge, so a copy does not rerun prod's estimates and queue re-attribution across every site |

User emails are retained. Connect a separate TRMNL installation to Dev after each copy;
production installation credentials are cleared. Beta's Tesla crons skip users without
tokens; sign in on beta to give it its own grant (it lasts until the next copy).

When a table holds new secrets, add its rule to `sanitize-dev-copy.sql` in the
same PR that creates the table.

## Application connections

Keep separate Vercel entries for `DATABASE_URL` and `NEXT_PUBLIC_APP_URL` in each environment. Development points to local Supabase on port 54322 and the app on localhost port 5173. Preview uses the marked Dev database and beta origin. A default environment pull should never import the production database. Check the destination before replacing local overrides.

Both application pools verify [the Dev marker](#the-dev-marker) on each new remote connection outside production, before lending it to a caller. Preview always checks, even for a local address. Other non-production processes can use loopback or Unix sockets without a marker. Avoid forwarding a production database through those addresses. If verification fails, check the selected project and marker permissions. Restart running processes after correcting environment files to drop existing connections.

The production runtime and scheduled Resend contact sync set both `VERCEL_ENV` and `NODE_ENV` to `production`. Keep this combination out of development. The pool check does not cover independent SQL clients, dumps or migrations. Those tools still need their own target checks.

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
  nothing, it stops a following file, and the scrub does the right thing with the
  marker. CI runs it in the **Run Tests** job.
- `scripts/dev-copy-guards.test.ts` (part of `npm test`) checks that no migration
  mentions the marker, that no job other than `verify-db` references the dev-only
  scripts, that the guard runs before the `DROP SCHEMA`, that the secret check
  runs before any database step, that the data dump carries the full energy
  history (and the retired slice scripts stay gone), and the project-ref check
  itself.
- `scripts/copy-dev-archive-objects.test.ts` and
  `src/lib/history-archive/bucket-guard.test.ts` cover the object copy and the
  bucket guards above; `scripts/copy-dev-archive-objects.postgres.test.ts` (run by
  `npm run test:dev-copy:postgres`) runs the year-file step against the real
  `SiteDayYearFile` migration.
