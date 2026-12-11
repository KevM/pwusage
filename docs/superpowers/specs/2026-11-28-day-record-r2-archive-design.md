# Day-record history archive on Cloudflare R2 — design

Status: Approved (2026-11-28)

## Intent

Database egress keeps coming back as a worry, and the next features read far more history per
site than anything does today. The ROI feature prices history back to install (2018 for some
sites). The on-device solar layout detector reads a year of 5-minute solar data. History
onboarding pulls years for each new site. With every byte of that served out of Postgres, the
current Supabase tier was estimated to carry roughly 100–200 sites. Moving the 5-minute day data
for finished periods into object storage removes it from both database egress and database size,
so the same tier carries more sites.

Archiving also shrinks every database backup. Each daily backup is a full dump of about 17 MB
zipped, about 38 MB of SQL (`docs/database-backups.md`), and most of it is day data. Without
payloads, the daily dump's Supabase egress (about 1.1 GB a month, the largest regular egress item)
and the ~32 retained backups in Vercel Blob both drop by most of that.

Measured in Prod on 2026-11-28: the database is 97 MB, and `EnergyDayArchive` is 29 MB of it
(14 MB of compressed day data, about 2.1 KB per site-day across 7,365 days and 53 sites).
`EnergyDaySummary` is 6 MB. Oakridge (1000000000000001) has 1,098 days and is the test site.
At today's site count, growth is about 45–60 MB a year before onboarding back to install.

Most of the other 68 MB isn't history. It's `cron.job_run_details` (31 MB, 7.7 MB live) and
`net._http_response` (13 MB, 4 KB live): space left over from deletes, which only `VACUUM FULL`
returns. So archiving takes 14–29 MB out of the database. The size win is real but secondary. The
main win is egress, which grows with every history-heavy read.

## Goals

- Finished months, and later finished years, of day data live in R2, not Postgres.
- Reads that span archived periods cost no Supabase egress for the day data.
- Billing and coverage reads that work from metadata and summaries are unchanged.
- Routes that read archived data stay fast enough for their screens, with the existing settled
  month cache absorbing repeat reads. *(Superseded 2026-11-30: the month cache was removed and reads go
  straight to R2; see `DesignDecisions.md`, "Day-record archive in R2".)*
- Oakridge is the first site archived, end to end, before any other site.

## Non-goals

- Letting the phone download archive files directly (signed URLs). The file format should allow
  this later, but this project serves everything through the server.
- Moving `EnergyDaySummary`, metadata or attribution out of Postgres.
- Changing the day-record codec or the record format.
- Historical tariff entry or the ROI feature itself.

## Anti-goals (a failure even if it works)

- Any path that can lose day data. A row may only drop its payload after the archive object is
  written and verified. An object may only be deleted after no row (and no backup still kept)
  points at it.
- Silently treating an archived day as empty. Today several paths read `!row.payload` as "empty
  day" (for example `reattributeArchiveChunk`, store:420). Every such check must learn about
  archived days.
- The Dev or beta app touching the production bucket at all. Only the CI copy job reads it.
- Archive reads that get slower with each new site or year (no listing buckets at read time).

## Constraints

- Vercel Hobby: functions are capped at `maxDuration` 60 s. Crons are Supabase `pg_cron` jobs that
  call Vercel routes with `Bearer CRON_SECRET` (pattern: `db-migrations/20261017203000_heal_gaps_cron.sql`,
  `src/app/api/cron/heal-gaps/route.ts`).
- Supabase 500 MB is shared between Prod and Dev. Disk is only reclaimed by `VACUUM FULL` (or a
  table rewrite). Clearing a payload only frees space for reuse inside the table.
- Cron egress budget: per-site crons must use a bulk pre-check and skip idle sites (see memory
  note on cron egress).
- The Dev database is a copy of Prod. The data dump slices `EnergyDayArchive`/`EnergyDaySummary` to
  the last 45 days for every site, Oakridge included (`docs/dev-database-copy.md`, since
  `cb0f3436`). The oldest 2–4 weeks of that slice fall in a month Prod may already have archived.
- `DesignDecisions.md` (relative-flow provenance, append-only tariff versioning) still applies: the
  archive stores the same records, not new derived data.
- No S3/R2 client is in the app today. `@vercel/blob` is used only for database backups.

## Approaches considered

**A. Server-side tiered archive (chosen).** A cron packs finished months into R2 objects, and later
packs a finished year into one object. Postgres keeps every row and summary plus a pointer to the
bytes. Reads go through the history store and use HTTP range requests.

**B. A, plus the phone downloads directly.** For the big mobile reads, the server hands out
short-lived signed R2 links and the phone decodes the files itself. This also removes Vercel
bandwidth and function time, but it ties the iOS app to the file format and needs a Swift decoder.
Deferred. A's file format is chosen so B can be added on top.

**C. Read summaries instead.** ROI may only need daily totals by rate period, which
`EnergyDaySummary` already has and Postgres sums without moving day data. That's cheap, but the
detector still needs 5-minute solar for a year, so it can't replace A. ROI should still use
summaries wherever they're enough.

Provider: **Cloudflare R2.** Downloads are free, the free tier gives 10 GB of storage, 1M writes
and 10M reads a month, and the API is S3-compatible. Supabase Storage counts against the same
egress quota, so it fixes nothing. Vercel Blob's Hobby transfer limits are tight.

## Design

### What gets archived, and when

- **Months only once they've ended.** A month is eligible once its last day ends at or before the
  site midnight `DAY_GAP_HEAL_DAYS` (14) days ago. This was also the settled-month cache's rule
  (that cache has since been removed), so "settled" means one thing everywhere.
- **Heal before archiving.** For an eligible month, any day that's missing, `open` or `gapped` is
  refetched from Tesla first (`Importer.refetchDays`, `importer/index.ts:206`), if the site has a
  working token. If a day still can't be filled (Tesla returns nothing, or the token is revoked),
  the month is archived anyway, with those days recorded as `gapped`/`empty` and their status kept.
  Otherwise a revoked site's months would never archive. Each heal attempt is recorded so it
  isn't retried every run, along with why the day is still unfilled: `no_token` (we couldn't ask
  Tesla) or `tesla_missing` (Tesla answered with nothing).
- **Re-auth after archiving.** When a revoked site re-authorizes, its archived `no_token` days are
  queued for a refetch. Finding them is a metadata query in Postgres, with no R2 read. A refetched
  day goes through the normal "writes to archived days" path below: its bytes land back in
  Postgres, and the next archive run writes a new revision of that month or year object. Nothing
  else has to be backfilled. `tesla_missing` days are not retried automatically. Revisiting those
  needs the explicit repair policy already noted in `TODO.md` (existing settled gaps).
- **Years once all twelve months are archived** (or, for the site's first and last years, all the
  months the site has). Their bytes are packed into one year object, the rows are switched to it,
  and the month objects are deleted after a grace period (below).
- **What stays in Postgres for archived days:** the whole row except `payload`, which becomes NULL.
  That includes `checksum`, `payload_checksum`, metadata, attribution and status, plus the new
  pointer columns. All `EnergyDaySummary` rows stay.
- **The current month and anything not yet eligible** stay in Postgres as they are today. In
  practice that's about the last 1.5–2.5 months.

### Object format

Each object holds one site's period:

- Key: `v1/{siteId}/{yyyy}.bin` for a year, or `v1/{siteId}/{yyyy}-{mm}.bin` for a month. On a
  rewrite, a revision suffix is added (`…/{yyyy}-{mm}.{rev}.bin`), so a key is never overwritten.
- Body: the existing compressed day payloads, byte for byte, concatenated in day order. No
  re-encoding, so every day's `payload_checksum` still verifies against its slice.
- A small trailing index (JSON or fixed binary) lists, for each day, its day start, offset, length
  and checksum. Readers don't need it, because offsets are stored in Postgres. It's there so the
  file can be checked or rebuilt on its own, and for option B later.
- The index is stored inside the same object, after the day bytes, not as a separate file. The
  object ends with a fixed-size footer (magic bytes, format version, index offset and length), so
  a reader that has no Postgres offsets can fetch the last few bytes, then the index, then any day.
  The index is not compressed: a year's index is about 15–25 KB, and it's rarely read.

No compression on top. Each day is already compressed (brotli or gzip), and compressed data
barely compresses again. Compressing the whole file would also break ranged reads, because you
can't jump into the middle of a compressed stream, and it would mean per-day checksums no longer
match the stored bytes. Objects are stored as `application/octet-stream` with no
`Content-Encoding`, so nothing between R2 and the reader decompresses or re-encodes them.

Oakridge's sizes for reference: about 65 KB for a month and 780 KB for a year.

### New columns on `EnergyDayArchive`

- `archive_object text NULL`: the object key.
- `archive_offset integer NULL`, `archive_length integer NULL`: this day's byte range in the object.
- `archive_bucket text NULL`: which bucket (see Environments). It's stored per row so every reader and
  deleter can check it belongs to their own environment. The Prod→Dev copy rewrites it.
- Constraint: either `payload IS NOT NULL`, or all four archive columns are set, or the day is
  `empty`. `EnergyDayArchive_empty_record_check` is replaced so that "non-empty and no payload" is
  legal only with a pointer.

### Archive job (cron)

A new `pg_cron` → `/api/cron/archive-history` route, run daily in a quiet hour, budgeted under 60 s:

1. Bulk pre-check in one query: sites with eligible months that have payloads still in Postgres,
   oldest first. Idle sites with nothing eligible cost one row-free probe.
2. For each `(site, month)` while budget remains:
   - Heal step (above). Skip to the next run if healing used the time budget.
   - Read the month's payloads, build the object, `PUT` it to R2.
   - Verify: `HEAD` (size), plus a ranged `GET` of a sampled day, and check its `payload_checksum`.
   - In one transaction, under the same site lock the writers use, set the pointer columns and
     NULL out `payload` for exactly the revisions that were packed (`WHERE revision = …`). A row
     whose revision changed in the meantime keeps its payload and is retried next run.
3. Year roll-up runs in the same job for years that qualify: build the year object from the month
   objects (or from Postgres for any day not yet archived), verify, switch the pointers in one
   transaction, then queue the month objects for deletion.
4. Deletion is deferred. An object becomes *unreferenced* when no `EnergyDayArchive` row points at
   it anymore. That happens when a year roll-up replaces twelve month objects, when a repair
   writes a new version of a month object, or when a site's rows are deleted. An object no row points at is deleted 90 days after it became
   unreferenced. That's longer than the ~10-week rotation of daily plus weekly backups
   (`docs/database-backups.md`), so restoring any rotated backup still finds its bytes.
   Pre-migration and hand-kept backups aren't protected: restoring one older than 90 days may hit
   missing archived days, which is a loud read failure, not silent loss. *(Builder-check call.)*
   An `ArchiveObjectTombstone` table (key, bucket, unreferenced_at) is the to-delete list. Rather
   than every code path that deletes or re-points rows remembering to add to it, entries are
   written by a database trigger whenever the last row pointing at an object is deleted or
   re-pointed, so account deletion, site merge, the Site cascade and Dev pruning are all covered
   without hooks in each path. The trigger records the row's `archive_bucket`, and each
   environment's job deletes only tombstones for its own bucket, so Dev pruning a row that points
   at a Prod object never deletes the Prod object. *(Builder-check call.)*

After the first big run on Prod, a one-off `VACUUM FULL "EnergyDayArchive"` returns the disk space.
It's scheduled by hand, because it locks the table.

### Reads

`CompactHistoryStore` stays the only reader. Every method that selects `payload` today
(`readSnapshot`, `readArchivedDays` → `readSolarDays`/`readEnergyDays`, `reattributeArchiveChunk`,
the edge-day paths of `readAggregateSnapshot`/`readScalarSnapshot`, `getLatest*` fallbacks) also
selects the pointer columns. A new resolver then fills in missing payloads:

- Group the archived rows by object and coalesce adjacent byte ranges, so a date range in one
  object is a single ranged `GET`.
- Fetch the objects in parallel, slice the bytes, verify each day's `payload_checksum` in Node, and
  hand the bytes on as if they'd come from Postgres. Decoding and summary verification are
  unchanged.
- The existing settled-month `unstable_cache` stays in front of `readSolarDays`. It doesn't cover
  `readEnergyDays` (used by `/api/mobile/solar-history`, the detector's year read) or the analysis
  route. This project adds the same per-settled-month cache to `readEnergyDays` before any site
  other than Oakridge is archived. Measure the analysis route and decide whether it needs one too.
  *(Builder-check call.)* *(Superseded 2026-11-30: both caches were removed; reads go straight to R2.)*
- An R2 failure fails the read loudly (as a Postgres failure would), never as an empty day.

`getLatest*` paths only touch recent days, which are never archived, but they go through the
resolver anyway for safety.

### Writes to archived days

- **Tariff re-attribution** (`reattributeArchiveChunk`) currently reads `payload`, re-encodes it and
  calls `replaceDay`, which deletes and reinserts the row. For an archived day it reads the bytes
  through the resolver, recomputes summaries, and writes the new revision with the same pointer.
  This is allowed because the re-encoded bytes are identical (same samples, same codec; the
  existing round-trip check plus a `payload_checksum` equality check). If the bytes differ, the day
  is written back to Postgres with its payload, and its pointer is cleared, so the next archive run
  repacks that month.
- **`updateUnchangedDay`** checks `encode(sha256(payload),'hex')` in SQL. For archived rows it
  compares `payload_checksum` only (the checksum was verified when archived).
- **Any refetch or repair** that changes an archived day's bytes goes through `replaceDay` as today:
  the new row has its payload in Postgres and no pointer. The month becomes partly archived. The
  next archive run writes a new revision of that month's object (or, for a rolled-up year, a new
  year object), and the old object goes to the tombstone queue.
- Every `!row.payload` "empty day" check becomes "`status = 'empty'`" or "no payload and no
  pointer".

### No second copy

R2 holds the only copy of archived day data. There's no backup bucket or Vercel Blob copy, which
was decided after weighing Blob quota (shared with database backups) against the risk. The
safeguards are:

- Tesla's API can re-serve any site's history. Recovery is a re-import through the existing
  onboarding/backfill path. It needs a working token. A revoked site isn't getting new data and
  isn't an active user, so its lost history is re-imported when it re-authorizes, the same way
  its `no_token` days are.
- Deferred deletion: superseded objects survive 90 days.
- The delete step re-checks, at delete time, that no row in its own database points at the key,
  and deletes only keys in its own bucket.

### Account and site deletion

When a site's history is deleted because its account is deleted (`account-deletion-repo.ts`,
`purgeOrphanedSites` in `site-repo.ts`), its archive objects are deleted right away, not after the
90-day delay. That means every key under `v1/{siteId}/` in the environment's own bucket. The delete runs after the database transaction commits. If it fails, the
tombstones are already marked `delete_now` and the archive job retries them on its next run. A site
merge or a repair that only re-points rows keeps the normal 90-day delay. Dev never deletes
Prod-bucket objects, even when it deletes a site.

The privacy page (`src/app/privacy`) is updated in the same change: archived energy history is
stored with Cloudflare R2 (named as a processor), and it's deleted with the account, with copies
in backups removed within the backup window.

### Environments

- Two buckets: `pwusage-history-prod` and `pwusage-history-dev`. Beta uses the Dev bucket.
- The Prod app has read/write credentials for the prod bucket only. The Dev and beta apps have
  read/write credentials for the dev bucket only. No app holds credentials for another
  environment's bucket.
- **The Prod→Dev copy carries archive files across.** After restoring the 45-day slice, the copy
  job (CI) lists the distinct `archive_object` keys in the copied rows, and copies each one from
  the prod bucket to the same key in the dev bucket, skipping keys already there. A key always
  holds the same bytes (a rewrite gets a new revision suffix), so a key already present is
  already correct, and after the first run each copy moves only files Prod wrote since the last
  one. The copy then sets `archive_bucket` to the dev bucket on every copied row. Offsets stay
  valid. Only the CI copy job holds a prod-bucket read-only token (plus dev-bucket write).
- **Dev cleanup is a sweep at the end of the copy, not the 90-day tombstone delay.** Once the copy
  finishes, Dev's rows are the complete truth for the dev bucket. The copy lists the dev bucket
  and deletes every key, outside the `dev/` prefix, that no Dev row points at. That removes files
  Prod has since replaced or rolled up, and files for sites that dropped out of the copy. Dev
  has no backups to restore, so it doesn't need the delay. The tombstone trigger still runs in
  Dev, so account deletion in Dev deletes dev-bucket files right away through the same code as
  Prod.
- The Dev archive job runs only by hand, and writes under a `dev/` key prefix so it never collides
  with a key copied from Prod. Each copy wipes Dev's database, so the sweep also deletes `dev/`
  keys no Dev row points at.
- `scripts/prune-dev-copy.sql` keeps deleting old rows. The tombstone trigger records those
  deletions, and the end-of-copy sweep makes them moot. The dev-copy doc gains a section on all of
  this. (Superseded by rollout step 7: the copy now carries full history, there is no prune, and
  tombstones naming the Prod bucket are dropped.)
- Local tests use an in-memory or filesystem fake behind the same small interface (`put`,
  `getRange`, `head`, `list`, `copy`, `delete`). One integration test runs against a real R2 Dev
  bucket when credentials are present.

### Latency expectations

Postgres day-data queries today average 10–17 ms of execution (`pg_stat_statements`), plus the
pooler round trip. An uncached R2 GET from a Vercel function is expected to take 30–150 ms before
the first byte. Before rollout the builder measures, from the production Vercel region:

- a single-day ranged GET, a one-month range from a year object, and a full Oakridge year;
- `/api/mobile/solar-history` and the analysis route for Oakridge, cold and warm cache, before and
  after archiving.

The bar: warm-cache reads unchanged, and cold reads of a year no more than about 300 ms slower
than today. Otherwise, rethink the fetch pattern (for example parallel per-month ranges) before
archiving more sites.

### Rollout

1. Schema, resolver, fake store and tests. Everything is behind a flag, and nothing is archived.
2. Archive Oakridge's months in Dev, then measure. The Dev copy holds only 45 days, which is not
   one complete month. So first a hand-run script copies about three complete months of Oakridge's
   rows from Prod into Dev (roughly 200 KB of egress). In Dev the archive job runs only when started
   by hand, never on a schedule (see Environments).
3. Archive Oakridge in Prod, then measure. Run `VACUUM FULL` by hand.
4. Turn on the year roll-up for Oakridge.
5. Enable for all sites, then run `VACUUM FULL` again.
6. Update `README.md` files, `docs/dev-database-copy.md`, `DesignDecisions.md` (why: the archive
   pointer model and deferred deletion) and `TODO.md`.
7. Revisit the Dev copy's 45-day slice once everything is archived. Done 2026-11-30: with payloads in
   R2 the day tables are about 16 MB on Prod, so the copy now takes full history for every site in
   the data dump, and the slice's export, load and prune scripts (and the hand-run month loader from
   step 2) are gone. Objects still reach Dev by copy into the dev bucket, never by a Dev read of
   Prod's bucket. See `docs/dev-database-copy.md`.

7. Follow-up, after every site is archived: revisit the Prod→Dev copy's 45-day slice and prune.
   Archived rows have no payload, so a full copy of the rows is roughly metadata plus summaries
   (~12 MB today versus 35 MB with payloads). Decide then, from measured dump size, whether the
   slice still pays for itself.

## Left to the builder

- The R2 client (the AWS S3 SDK v3 with the R2 endpoint, or a minimal signed `fetch`), and exactly
  how the env vars are wired.
- The binary layout of the trailing index.
- Batching and time-budget numbers for the cron, within the 60 s cap and the egress budget.
