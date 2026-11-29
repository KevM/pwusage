# history-archive

Moves settled day-record payloads (`EnergyDayArchive.payload`) from Postgres into Cloudflare R2.
Design: `docs/superpowers/specs/2026-11-28-day-record-r2-archive-design.md`.

- `object-store.ts` — `ArchiveObjectStore` interface plus `ObjectExistsError` (conditional put hit an
  existing key) and `ArchiveReadError` (any R2 read failure or short read). No `copy`: copying is
  head + `getRange` + `put`.
- `r2-object-store.ts` — Cloudflare R2 client (S3 API, region `auto`). `put` is create-only
  (`If-None-Match: *`); a 412 becomes `ObjectExistsError`.
- `memory-object-store.ts` — in-memory fake for tests, with `failNext(op, error)` fault injection.
- `config.ts` — env switches: `HISTORY_ARCHIVE_ENABLED`, `HISTORY_ARCHIVE_KEY_PREFIX` (`dev/` in
  Dev/beta), `HISTORY_ARCHIVE_SITE_IDS`, `HISTORY_ARCHIVE_YEAR_ROLLUP`, and the `R2_*` credentials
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
  window whose non-empty days all point at month objects, none inline; a first partial year counts) and
  `rollUpYear` (reads the year via `readMonthForArchive`, packs one `YYYY.bin` object, then the same
  put/verify/attach as `archiveMonth`, shared as `putVerifyAttach` in `archive-month.ts`). The trigger
  tombstones the month objects once unreferenced.
- `sweep-tombstones.ts` — `sweepTombstones` deletes objects in this bucket that no row references:
  `delete_now` tombstones at once, others after `TOMBSTONE_DELAY_DAYS` (90). References are re-checked in
  SQL before each delete (a referenced object only loses its tombstone); the object is deleted before its
  tombstone row so a crash retries. `post-delete-sweep.ts` (`sweepAfterDeletion`) is the best-effort
  post-commit call from account deletion and `purgeOrphanedSites`, which set
  `pwusage.archive_delete_now = 'on'` (transaction-local) before deleting the archive rows; it skips when
  R2 is unconfigured and logs, never throws, on failure.
