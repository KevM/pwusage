# Smaller day rows before the history backfill

Status: built (2026-12-01) · branch `perf/day-row-footprint`
Related: [history to install backfill](./2026-12-01-history-to-install-backfill-design.md),
[R2 archive](./2026-11-28-day-record-r2-archive-design.md), [year files](./2026-11-30-day-year-files-design.md).

## Why

An archived day still costs about 2.25 KB in Postgres although its payload is in R2. The backfill adds
about 49.5k days, and the Dev copy carries the whole history, so the shared 500 MB quota (Prod + Dev)
would go from about 157 MB to about 380 MB. The goal is to cut the per-day cost before the backfill runs.

Prod, 2026-12-01 (read-only `pg_column_size` over 7,008 archived rows): a row is about 1,013 B, of which
`latest_metadata` is 264 B, `attribution` 260 B and the four hex checksums 65 B each.

## Audit

### `attribution` (segment timeline)

- **Writers:** `CompactHistoryStore.replaceDay` (every fetch, `reattributeArchiveChunk`); nothing else
  inserts or updates it. `updateUnchangedDay` compares it.
- **Readers:** `detailColumns` (every chart, snapshot and partial-window read, re-attribution), the
  aggregate read's whole-day rows, the current-day guard of the scalar read (`->'segments'`), the
  re-attribution scan (`tariff-reattribution.ts`), and the SQL digest functions
  `verify_compact_day_metadata` and `verify_compact_day_range`, which hash it into `metadata_checksum`.
- **Not read by:** the year-file digest, the `/days` ETag (`getDayVersions`), `/days` JSON, year-file
  bodies, the archive objects, the dev-copy and sanitize scripts. `timelineRevision` only feeds the digest.
- **Sharing:** 3,057 distinct values over 7,419 rows. New writes use `effective-tariff:{id}`, which repeats:
  one site has 14 distinct timelines over 1,101 days. Most of the rest are legacy
  `v1-conversion:{uuid}` timelines, one per day, which can't be shared without rewriting their digest.
- **Re-attribution** rewrites a day as a new revision anyway, so it can point the new row at a shared
  timeline. No caller needs to rewrite JSON in place.

### `latest_metadata`, `latest_checksum`, `EnergyDayArchive_soc_timestamp_idx`

- **Writer:** `replaceDay`. `updateUnchangedDay` compares `latest_checksum` and verifies it in SQL.
- **Readers:** `getLatestEnergyData` (newest two days with samples; TRMNL, live page, today refresh),
  `getLatestBatterySoc` (the mobile live route, a two-hour window), and `updateUnchangedDay`.
- **Archived days:** an archived day is settled, at least 14 days old. The projection is read only for a
  site whose newest stored day is archived (a dormant site), or for a historical SOC window. Both paths
  already decode the payload when the projection can't answer, so the projection can go.
- **`soc_timestamp_idx`:** only the SOC query's `ORDER BY` used it. Prod `pg_stat_user_indexes` shows 10
  scans since March, the last on 2026-11-02. A projected SOC lies inside its own day, so the query is
  now bounded by the window's days through the primary key.

### Checksums

- `checksum`: SHA-256 of the decompressed payload. The codec verifies it on every decode. It is also part
  of the latest-projection digest and `updateUnchangedDay`. On archived rows it duplicates
  `payload_checksum` (decompression is deterministic), but it is the codec's integrity contract.
- `payload_checksum`: SHA-256 of the stored bytes. It is used by R2 reads, the archive index, the
  year-file digest, the `/days` ETag and the identical-refetch checks. Needed.
- `metadata_checksum`: the summary-and-timeline digest every billing read verifies. Needed.
- `latest_checksum`: goes with `latest_metadata`.

## Decisions

1. **Shared timelines.** A new `DayAttribution (id bigint PRIMARY KEY, attribution jsonb)` table, where the
   id is the first 8 bytes of SHA-256 over the canonical jsonb text. Rows hold `attribution_id`.
   `intern_day_attribution(jsonb)` upserts and raises on a hash collision.
   `day_attribution_of(attribution, attribution_id)` is the only way to read a timeline, inline or shared.
   The id is content-derived, not a sequence, so it means the same timeline in Prod, in every Dev copy and
   in a dev-history snapshot, and nothing needs remapping. Legacy `v1-conversion:` timelines stay inline:
   sharing a one-off value costs more than it saves. Rows are never deleted; unreferenced ones are a few
   hundred bytes.
2. **No latest projection on archived days.** `attachArchivePointers` nulls it, and `replaceDay` writes
   none when it keeps a pointer. `updateUnchangedDay` accepts a missing projection on an archived row. The
   latest readers decode an archived day's payload instead. The index is dropped.
3. **Checksums: not converted to `bytea` in this change; done next, as expand-then-contract** (see "Checksums as
   bytea" below). A type change can't be made in place: the old code, which keeps running between the migration
   and the deploy (a few minutes), reads hex strings and writes hex parameters, so every history read and day
   write would fail in that window. `checksum` is not dropped on archived rows either. It would save 65 B, but
   the codec's integrity check would have to change for every reader.
4. **Summary indexes: unchanged.** On Prod, `EnergyDaySummary_schedule_idx` has 239k scans,
   `EnergyDaySummary_tariff_idx` 18 (the last on 2026-11-10), and the unique key backs the upsert and the
   cascade. `tariff_idx` also serves the foreign-key check when a `Tariff` row is deleted (account and site
   deletion), so "rarely scanned" doesn't mean "unused". Leave it.

What doesn't change: bills, attribution, `/days` JSON and year-file bodies. Neither the year-file digest
nor the `/days` ETag reads these columns, so `YEAR_FILE_SCHEMA` and `ETAG_SCHEME` are not bumped and no
year file is rebuilt.

## Migration and backfill

`20261201120542_day_row_footprint.sql` only expands the schema. It adds the table, the nullable column and
its foreign key, replaces the `attribution_check` constraint (exactly one of inline or shared for a day with
samples), adds the three functions, swaps the two digest functions to `day_attribution_of`, and drops the SOC
index. No row is rewritten, so the old code still reads and writes correctly until the deploy finishes.

- **Locks:** `ADD COLUMN` (nullable, no default) and `ADD CONSTRAINT … FOREIGN KEY` take a brief
  `ACCESS EXCLUSIVE`/`SHARE ROW EXCLUSIVE` lock. Re-adding the check validates 7.4k rows under
  `ACCESS EXCLUSIVE`, which takes milliseconds locally and well under a second on Nano. `DROP INDEX` is
  instant. No advisory locks are used.
- **Existing rows** are compacted by the archive cron (hourly), not the migration. Each pass runs one
  `compactDayRows` statement of at most 1,000 rows (`FOR UPDATE SKIP LOCKED`, 3 s lock timeout, 15 s
  statement timeout). It interns each inline timeline, nulls it, and drops the projection of archived rows.
  It is idempotent and resumable. Locally, 730 rows took 26 ms. Prod's 7.4k rows drain in about eight
  hourly passes, each well under a second. Rows the old code writes during the deploy window are picked up
  the same way.

## Measurements

Local Postgres 18 with realistic rows: 730 archived days of one site under a weekday-peak TOU plan, 288
samples a day, and Prod-like column sizes (timeline 312 B, projection 292 B). Each figure is after a
`VACUUM FULL`.

| per day | before | after |
| --- | --- | --- |
| `EnergyDayArchive` row (`pg_column_size`) | 1,100 B | 440 B |
| `EnergyDayArchive` heap | 1,178 B | 460 B |
| `EnergyDayArchive` indexes | 269 B | 191 B |
| `EnergyDaySummary` (heap + indexes) | 786 B | 786 B |
| `DayAttribution` (5 timelines, fixed 32 kB) | 0 | ≈ 45 B, falling as days grow |
| **Total** | **≈ 2,267 B** | **≈ 1,493 B** (−34%) |

The "before" total matches Prod's measured ≈ 2.25 KB per archived day.

**Prod projection:**

- An archived day goes from ≈ 2.25 KB to ≈ 1.5 KB.
- The backfill's 49.5k days add ≈ 74 MB per database instead of ≈ 110 MB.
- Compacting today's 7.4k days frees ≈ 5.5 MB per database. Prod reuses the space for new rows (the file
  doesn't shrink without `VACUUM FULL`). The Dev copy is reloaded each time, so it starts compact.
- Shared quota after the backfill: ≈ 157 MB + 2 × 74 MB ≈ **305 MB of 500** (was ≈ 380 MB).

What's left per day is mostly summaries (≈ 0.8 KB, about 2.7 rows and the unique key) and the three hex
checksums (≈ 195 B). The checksums are the next change (below); the summaries are the one after.

## Checksums as `bytea` (2026-12-01, branch `perf/day-checksums-bytea`)

Four SHA-256 checksums per row (`checksum`, `payload_checksum`, `metadata_checksum`, `latest_checksum`) were
64-character hex text, 65 B each in the heap. As 32-byte `bytea` they are 33 B each: 32 B less per checksum.
An archived row holds three (the projection and its checksum are gone), so **−101 B a day, ≈ 5 MB per
database after the backfill's 49.5k days**.

**Expand (this change).** Migration `20261201125931_day_checksums_bytea.sql` adds four nullable `*_bin`
columns, one `CHECK` each (`NULL`, or 32 bytes equal to `decode(hex column)`), and swaps the three digest
functions (`verify_compact_day_metadata`, `verify_compact_day_range`, `verify_compact_latest_metadata`) to read
a checksum as its twin in hex when set. The hex columns, their values and their constraints don't change, and
the migration rewrites no row.

- **Code writes both forms** (`replaceDay`; `attachArchivePointers` and `compactDayRows` null `latest_checksum_bin`
  with `latest_checksum`) and **reads a checksum through `checksumHexSql`**: the twin as hex when set, else the
  hex column. Everything above the SQL still sees hex strings.
- **Hashes stay byte-identical.** The `/days` ETag input (`getDayVersions().payloadChecksum`), the year-file
  digest (`day-year-files.ts`), the latest-projection digest (hashes the payload checksum's hex text),
  the codec's integrity check, the archive index and R2 payload verification all consume the hex form, so
  `YEAR_FILE_SCHEMA` and `ETAG_SCHEME` aren't bumped, no year file rebuilds and no client cache busts. Tests pin
  the digest against a copy of the pre-change expression over hex-only, half-converted and fully converted rows.
- **Conversion.** `convertDayChecksums` (archive cron, after `compactDayRows`, before re-auth refetches) is one
  statement of at most 1,000 rows, `FOR UPDATE SKIP LOCKED`, 3 s lock timeout and 15 s statement timeout. It sets
  each missing twin to `decode(hex column, 'hex')`; idempotent and resumable. Prod's ≈ 7.4k rows drain in about
  eight hourly passes; rows the old code writes during the deploy window are picked up the same way.
- **Locks and time.** `ADD COLUMN` (nullable, no default; no table rewrite, same table file) and the four
  `ADD CONSTRAINT … CHECK` take `ACCESS EXCLUSIVE` for the migration's transaction, with `lock_timeout = '5s'`
  so it fails fast behind a long query. Each check is `NULL` on every existing row. No advisory locks. Locally
  the whole migration took 5.5 ms on 7.4k rows and 16.7 ms on 57k. A conversion batch of 1,000 took at most 39 ms
  (all 7.4k rows in 8 batches and 205 ms; 57k in 57 batches and 1.75 s).

**Deploy window.** Between the migration and the deploy the old code runs against the expanded schema. It
reads and writes only hex columns and calls the digest functions, whose new bodies give the same verdicts on
hex-only rows. Its writes leave the twins `NULL`, which the constraints allow. The previous commit's whole
suite (250 history tests) was run against the expanded schema to prove it. New code reads rows of either form.

**Contract (later, TODO.md).** After a read-only check that no row has a hex checksum without its twin, a
separate migration drops the hex columns (and recreates the constraints that mention them against the `bytea`
columns), `checksumHexSql` becomes `encode(x_bin,'hex')`, and `convertDayChecksums` goes. Land it before the
backfill is switched on in Prod: a dropped column's bytes stay in already-written tuples until a rewrite
(`VACUUM FULL`), so rows written dual-form first never get the saving.

**Measured** (local Postgres 18, 730 archived days of one site, row as `pg_column_size`, heap and indexes after
`VACUUM FULL`; the archived day keeps three checksums):

| per day | hex only (main) | dual-written (this change) | `bytea` only (after the drop) |
| --- | --- | --- | --- |
| row (`pg_column_size`) | 408 B | 507 B | 307 B |
| heap | 437.7 B | 549.9 B | 336.7 B |

Until the contract migration, rows written dual-form cost ≈ 99 B more, not less. A single checksum is 65 B as
hex and 33 B as `bytea`.

## Risks

- **Deploy window.** Between the migration and the deploy the old code runs against the expanded schema.
  It still writes inline timelines and projections, and the compaction picks those up later. Nothing the
  old code reads changes until the new code's cron runs.
- **Dormant sites.** When a site's newest day is archived, a latest read now does one ranged R2 GET
  instead of reading the projection (about 60–75 ms, as for any archived read). That's a rare path (TRMNL
  and the live page for a site with no recent day).
- **Hash collision.** 64-bit content keys over a few thousand timelines make one practically impossible.
  `intern_day_attribution` raises rather than sharing the wrong timeline.
- **Dev-history snapshots** now carry `attribution.csv` (the shared timelines their days use) and restore
  them first, refusing an id whose stored timeline differs. Snapshots taken before this change are refused
  by the existing column-signature check.
