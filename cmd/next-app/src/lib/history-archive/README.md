# history-archive

Moves settled day-record payloads (`EnergyDayArchive.payload`) from Postgres into Cloudflare R2.
Design: `docs/superpowers/specs/2026-11-28-day-record-r2-archive-design.md`.

- `object-store.ts` — `ArchiveObjectStore` interface plus `ObjectExistsError` (conditional put hit an
  existing key) and `ArchiveReadError` (any R2 read failure or short read). No `copy`: copying is
  head + `getRange` + `put`. `put` takes an optional content type; `signedGetUrl` presigns one GET
  (at most 15 minutes, no I/O).
- `r2-object-store.ts` — Cloudflare R2 client (S3 API, region `auto`). `put` is create-only
  (`If-None-Match: *`); a 412 becomes `ObjectExistsError`. `signedGetUrl` uses
  `@aws-sdk/s3-request-presigner`.
- `memory-object-store.ts` — in-memory fake for tests, with `failNext(op, error)` fault injection.
- `config.ts` — env switches: `HISTORY_ARCHIVE_ENABLED`, `HISTORY_ARCHIVE_KEY_PREFIX` (`dev/` in
  Dev/beta), `HISTORY_ARCHIVE_SITE_IDS`, `HISTORY_ARCHIVE_YEAR_ROLLUP`, the backfill's
  `HISTORY_BACKFILL_ENABLED`, `HISTORY_BACKFILL_SITE_IDS` and `HISTORY_BACKFILL_MAX_DB_MB` (default 220), and the `R2_*` credentials
  read by `objectStoreFromEnv()` (null when any is missing).
- `archive-object.ts` — pure pack format (no I/O). An object is `[payload_0 … payload_n][index JSON]
  [footer]`; the index is `[{"d": ISO dayStart, "o": offset, "l": length, "c": sha256 hex}]` and the
  16-byte footer is `PWHA` + u32 BE version (1) + u32 BE index offset + u32 BE index length. Readers
  fetch the footer, then the index, then one day by ranged GET. Days must be strictly ascending.
  Also builds keys (`monthKey`, `yearKey`, optional `.{rev}` suffix from `newRevisionSuffix()`).
- `archive-month.ts` — `findArchiveCandidates` (one query: site-local months with an inline payload that
  ended before the 14-day settled window, oldest first) and `archiveMonth` (pack, conditional put —
  retried once under a `.{rev}` key if an orphan holds the plain key — verify size and one sampled
  range, then `CompactHistoryStore.attachArchivePointers`). Rows whose revision changed since packing
  are skipped. A failure after the put tombstones the new object and leaves Postgres untouched;
  `ArchiveBusyError` means the site writer lock was held.
- `rollup-year.ts` — `findRollupCandidates` (one query: site-local years that ended before the 14-day
  window whose non-empty days are all archived and not yet in one year object: some point at a month object, or they span several year objects; a first partial year counts) and
  `rollUpYear` (reads the year via `readMonthForArchive`, packs one `YYYY.bin` object, then the same
  put/verify/attach as `archiveMonth`, shared as `putVerifyAttach` in `archive-month.ts`). The trigger
  tombstones the superseded objects once unreferenced.
- `day-year-files.ts` — settled site-years as gzipped `/days` day-record files for clients
  (`{prefix}v1/{siteId}/days/{yyyy}.{sha16}.json.gz`, `application/gzip`). `findYearFileCandidates` (one
  metadata query: settled years whose non-empty days are all archived and whose `SiteDayYearFile` row is
  missing or was built from different rows), `buildYearFile` (read, `dayRecordJson`, deterministic gzip,
  create-only put, record the row only if the year's digest is unchanged, then delete keys the row doesn't
  reference after that commit; both under a per site-year transaction advisory lock, `busy` if held) and `readCurrentYearFiles` (the rows whose digest still matches, for the manifest route
  `GET /api/site/[id]/days/years`). Design: `docs/superpowers/specs/2026-11-30-day-year-files-design.md`.
- `sweep-tombstones.ts` — `sweepTombstones` deletes objects in this bucket that no row references:
  `delete_now` tombstones at once, others after `TOMBSTONE_DELAY_DAYS` (90). References are re-checked in
  SQL before each delete (a referenced object only loses its tombstone); the object is deleted before its
  tombstone row so a crash retries. `post-delete-sweep.ts` (`sweepAfterDeletion`) is the best-effort
  post-commit call from account deletion and `purgeOrphanedSites`, which set
  `pwusage.archive_delete_now = 'on'` (transaction-local) before deleting the archive rows; it also lists
  and deletes every object under each deleted site's `{HISTORY_ARCHIVE_KEY_PREFIX}v1/{siteId}/` prefix in the
  environment's own bucket (`purgeSiteObjects`), tombstoned or not. On Dev that is only `dev/v1/{siteId}/`;
  copied prod-named objects there are removed through their `delete_now` tombstones. It skips when R2 is unconfigured and logs, never throws, on failure.
- `bucket-guard.ts` — `assertBucketMatchesDatabase`, called before any work by the cron route and
  `scripts/archive-history.ts`: a dev-marked database (`pwusage_env.environment`) needs the dev bucket
  (`R2_DEV_BUCKET`, default `pwusage-history-dev`) and the `dev/` prefix, and never the prod bucket by name
  (`R2_PROD_BUCKET`, default `pwusage-history-prod`); an unmarked database must not use the dev bucket.
- `payload-resolver.ts` — `resolveArchivedPayloads` turns pointer columns (`POINTER_COLUMNS_SQL`) back
  into payload bytes: inline rows pass through, archived rows are read by ranged GET (adjacent ranges
  in one object within 4 KiB coalesce into one request) and checked against `payload_checksum`. An optional
  counters argument collects the GET count and bytes.
- `heal-before-archive.ts` — `healMonthBeforeArchive` refetches a month's missing or open days from
  Tesla before packing (giving up is recorded in `ArchiveHealAttempt`); `findReauthRefetchDays` and
  `refetchReauthDays` retry given-up days once the site has re-authorized. `defaultHealDeps` wires the
  real Tesla client and importer.
- `backfill-history.ts` — `runBackfillPass`, the walk of each site's history back to its first real data
  (`/api/cron/backfill-history`, every 10 minutes). Gates first: a dev-marked database (`isDevDatabase` from
  `bucket-guard.ts`), `pg_database_size` over `HISTORY_BACKFILL_MAX_DB_MB`, or more than `BACKLOG_MAX_DAYS`
  settled days still inline stop the run before any Tesla call. Then up to 6 due sites, least recently run
  first: each moves its `SiteHistoryBackfill.checked_from` cursor (site-local date, starting 14 days back)
  down in 31-day slices toward `siteHistoryStart`, planning with `planMissingWindows` (covered slices cost
  no Tesla call) and filling with `Importer.ensureDataForRange` (15 Tesla days, 20 s per site). It ends
  at the history start or after 60 days below the oldest day with samples that hold `empty` records
  (Tesla's answer, never a skipped failure). A slice failing three runs is skipped but left unverified;
  if any day from the cursor to `started_from` lacks a record, the walk goes back to `started_from` (at
  most `MAX_REVISITS`, 6 h apart) before finishing as `finished-unverified`. That day goes to
  `Site.history_backfill_from` only when every day below it was verified. 429s set
  `User.tesla_history_retry_after`; no tokens wait a day; neither moves the cursor. `createBackfillStore` is the SQL;
  `defaultBackfillTesla` the importer wiring. Filled months go through this folder's ordinary archive path.
  Design: `docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md`.
- `compact-day-rows.ts` — `compactDayRows`, one bounded statement (`FOR UPDATE SKIP LOCKED`) that moves
  inline segment timelines into the shared `DayAttribution` table (legacy `v1-conversion:` ones stay inline)
  and drops the latest-sample projection of archived days. Idempotent; the archive pass runs it once with
  `COMPACT_ROW_LIMIT` (1,000). Design: `docs/superpowers/specs/2026-12-01-day-row-footprint-design.md`.
- `checksum-columns.ts` — the four day checksums live in 32-byte `*_bin` columns. `checksumHexSql`
  encodes them as hex so the `/days` ETag, year-file digest and archive index stay stable.
  The binary-writer deployment works with the expanded schema and the schema after the column drop.
- `run-archive-pass.ts` — `runArchivePass`, the one entry point for the cron and the manual script.
  Order per pass: sweep tombstones, compact a batch of day rows, re-auth refetches, archive months (limit 20), year roll-ups
  (limit 5) when enabled, then year day files (limit 10). Stops at its time budget (a year roll-up needs
  25 s left, a year file 10 s); a failing candidate is logged and skipped. Healing clients surface Tesla 429s
  instead of sleeping on `Retry-After`, and the pass stops with `stopped: 'rate-limited'`; the next hourly pass resumes.

Outside this folder:

- `src/lib/history-day-reads.ts` — the multi-month readers (`readEnergyHistoryDays`,
  `readSolarHistoryDays`; nothing is cached). A read is one
  `CompactHistoryStore` query for the whole range, then one ranged GET per archive object (a year object
  serves a year in one GET); days come back oldest first and an archived-day read failure fails the whole
  read. Pass a `HistoryReadStats` (`src/lib/history-read-stats.ts`) to log Postgres, R2 (time, days, GETs,
  bytes) and decode time. Why there is no cache: `DesignDecisions.md`, "Day-record archive in R2".
- `src/lib/solar-analysis-history.ts` — the solar-analysis refresh's reads: `readMonthDigests` (its cache
  keys, row metadata only) and `AnalysisYearLoader`, which reads a site-local year from its year day file
  when `readCurrentYearFiles` lists it (sha-256 checked; any failure falls back) and otherwise through
  `readEnergyHistoryDays`. Design: `docs/superpowers/specs/2026-12-01-solar-analysis-checkpoints-design.md`.
- `src/app/api/cron/archive-history/route.ts` — bearer-authenticated cron route; returns
  `stopped: 'disabled'` unless `HISTORY_ARCHIVE_ENABLED` is on and R2 is configured. 40 s budget, 50 s
  hard I/O deadline (Hobby 60 s cap).
- `db-migrations/20261129100000_history_archive_r2.sql` — pointer columns on `EnergyDayArchive`,
  `ArchiveHealAttempt`, `ArchiveObjectTombstone` and the triggers that write tombstones.
- `db-migrations/20261130212306_day_year_files.sql` — the `SiteDayYearFile` table.
- `src/app/api/site/[id]/days/years/route.ts` — the year-file manifest (presigned links, five minutes).
- `db-migrations/20261129100500_archive_history_cron.sql` — the pg_cron schedule for the route (hourly at
  :43 since `20261201080355_history_backfill.sql`; gated since `20261212081731_archive_history_gate.sql`).
- `archive-schedule.ts` — `recordArchivePass`, called by the cron route after each pass: sets
  `ArchiveHistorySchedule.next_run_at` to now when the pass did work or stopped early, otherwise 23 hours
  ahead (`ARCHIVE_IDLE_RECHECK_SECONDS`). The hourly job calls the route only when `archive_history_due()`
  (`20261212081731_archive_history_gate.sql`) finds that time passed or sees work in the database: a
  settled month with inline payloads, a re-authorized refetch or a due tombstone. Those checks copy
  `findArchiveCandidates`, `findReauthRefetchDays` and `sweepTombstones`; change them together
  (`archive-schedule.postgres.test.ts` compares them). Roll-ups, year files and compaction follow from
  the rerun after a pass with work, and the daily run catches anything else.
- `src/app/api/cron/backfill-history/route.ts` — the backfill route; `stopped: 'disabled'` unless
  `HISTORY_BACKFILL_ENABLED` and the archive (flag plus R2) are on. 35 s budget, 50 s hard I/O deadline.
  Logs one `cron.backfill-history.completed` event (`sitesTouched`, `daysFilled`, `sitesFinished`, `stopped`,
  per-site outcomes).
- `db-migrations/20261201080355_history_backfill.sql` — the `SiteHistoryBackfill` table and the backfill
  pg_cron schedule.
- `db-migrations/20261201120542_day_row_footprint.sql` — `DayAttribution` (segment timelines shared by
  content hash), `EnergyDayArchive.attribution_id`, `intern_day_attribution` / `day_attribution_of`, and
  the dropped SOC index.
- `db-migrations/20261201125931_day_checksums_bytea.sql` — the `*_bin` columns and their checks, and the digest
  functions reading a checksum through them.
- `db-migrations/20261201210825_day_checksums_binary_writers.sql` — fills any remaining binary checksums and
  mirrors writes into the hex columns while the binary-only app rolls out.
- `db-migrations/20261201211301_drop_day_checksum_hex.sql` — checks that every checksum was converted, drops
  the hex columns and mirror, recreates their checks and verifier inputs, and rewrites the table.
- `scripts/archive-history.ts` — manual archive pass (`--site`, `--rollup`), ignores the enabled flag.
- `scripts/measure-archive-latency.ts` — p50/p95 of a day, a month and a whole-object read for one key.
- `scripts/copy-dev-archive-objects.ts` — Dev-copy step: copies referenced objects from the prod bucket
  into the dev bucket, repoints rows, drops tombstones naming any other bucket and sweeps dev keys no
  day record (or, once that table exists, `SiteDayYearFile` row in the dev bucket) references. Settled-year
  day files go to `dev/{key}` (the folder Dev's manifest signs) and their `SiteDayYearFile` rows are
  repointed; a row whose prod object is gone is dropped.

Why it is built this way: `DesignDecisions.md`, "Day-record archive in R2".
