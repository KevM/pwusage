# Day-record R2 archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the 5-minute day data of finished months (later finished years) from `EnergyDayArchive.payload` into Cloudflare R2 objects, keeping every row, summary and metadata in Postgres with a pointer to the bytes.

**Architecture:** A new `src/lib/history-archive/` module owns the object store interface (R2 + in-memory fake), the object format (concatenated payloads + JSON index + fixed footer), the read-side resolver that fills `payload` from ranged GETs, and the archive job (heal → pack → put → verify → attach pointers; year roll-up; tombstone sweep). `CompactHistoryStore` stays the only reader/writer of day rows and gains pointer-aware reads and writes. A Postgres trigger keeps an `ArchiveObjectTombstone` to-delete list; a daily pg_cron job drives `/api/cron/archive-history`.

**Tech Stack:** Next.js App Router (Node runtime), TypeScript, `pg`, Vitest (unit + private local PostgreSQL via `scripts/test-compact-history.sh`), `@aws-sdk/client-s3` against R2's S3 endpoint, Supabase pg_cron + pg_net, GitHub Actions (`.github/workflows/ci.yml`).

**Spec:** `docs/superpowers/specs/2026-11-28-day-record-r2-archive-design.md`

All paths below are relative to `cmd/next-app/` unless they start with `docs/` or `.github/`.

## Global Constraints

- A row may only drop its payload after the object is written and verified (HEAD size + ranged GET of a sampled day checked against `payload_checksum`).
- An archived day must never read as empty. Every `!row.payload` "empty" check becomes `status = 'empty'` or "no payload and no pointer".
- Objects are never overwritten: every `PUT` is conditional (`If-None-Match: *`). Keys: `v1/{siteId}/{yyyy}-{mm}.bin` (month), `v1/{siteId}/{yyyy}.bin` (year); a rewrite adds a revision suffix `…/{yyyy}-{mm}.{rev}.bin` / `…/{yyyy}.{rev}.bin` (`rev` = 8 lowercase hex). The Dev app prefixes keys with `dev/`.
- No compression on top of the day payloads; objects are `application/octet-stream` with no `Content-Encoding`.
- A month is eligible once its last day ends at or before the site midnight `DAY_GAP_HEAL_DAYS` (14) days ago — the same rule as `settled-solar-archive-cache.ts`.
- Unreferenced objects are deleted 90 days after `unreferenced_at`; account deletion deletes immediately (`delete_now`).
- Each environment reads, writes and deletes only its own bucket (`pwusage-history-prod`, `pwusage-history-dev`; beta uses dev). A row whose `archive_bucket` is not the app's bucket is a read error, never a fetch from another bucket.
- Vercel Hobby: route `maxDuration = 60`; stop starting new work at 40 s, hard I/O deadline 50 s (`withIoDeadline`).
- Cron egress: one bulk pre-check query; idle sites cost no per-site queries.
- R2 failures fail the read loudly (throw), never return an empty day.
- Every migration is idempotent (the store tests apply them twice).
- iOS-facing behaviour is unchanged; no mobile contract change.
- Before writing R2 client code, fetch current `@aws-sdk/client-s3` docs via Context7 (range GET, conditional PUT, ListObjectsV2) — user rule.
- CI lint/typecheck/tests must pass: `npm run lint`, `npm run typecheck`, `npm test -- --run`, `bash scripts/test-compact-history.sh`.

## Review Focus

1. R2 errors or timeouts during a history read → the request fails with an error; no day is returned empty (Task 4 test `fails loudly when R2 errors`).
2. A day re-written (refetch/re-attribution) between packing and attaching → that row keeps its Postgres payload and is retried next run (Task 6 test `skips rows whose revision changed after packing`).
3. Month boundaries in the site's timezone across DST (America/Chicago March 2026, 23-hour day) → the month object holds exactly that month's site-local days (Task 6 test `packs a DST month by site-local days`).
4. `replaceDay`'s delete-then-insert that keeps the same pointer (re-attribution of an archived day) → no tombstone remains for the still-referenced object (Task 3 test `re-referencing an object clears its tombstone`).
5. A copied Prod row read in Dev before its bucket is rewritten → read error naming the bucket, no cross-bucket fetch (Task 4 test `refuses rows from another bucket`).

---

### Task 1: Object store interface, R2 client, in-memory fake, config

**Files:**
- Create: `src/lib/history-archive/object-store.ts`
- Create: `src/lib/history-archive/memory-object-store.ts`
- Create: `src/lib/history-archive/r2-object-store.ts`
- Create: `src/lib/history-archive/config.ts`
- Create: `src/lib/history-archive/README.md` (module overview; keep accurate in later tasks)
- Test: `src/lib/history-archive/memory-object-store.test.ts`, `src/lib/history-archive/config.test.ts`
- Modify: `package.json` (add `@aws-sdk/client-s3`), `example.env`

**Interfaces:**
- Produces:
  ```ts
  export interface ArchiveObjectStore {
    readonly bucket: string;
    put(key: string, body: Buffer): Promise<void>;            // conditional; throws ObjectExistsError if key exists
    getRange(key: string, offset: number, length: number): Promise<Buffer>;
    head(key: string): Promise<{ size: number } | null>;
    list(prefix: string): AsyncIterable<string>;               // all keys under prefix
    delete(key: string): Promise<void>;
  }
  export class ObjectExistsError extends Error {}
  export class ArchiveReadError extends Error {}               // wraps any R2 failure or short read
  export class MemoryObjectStore implements ArchiveObjectStore { constructor(bucket: string); failNext(op: keyof ArchiveObjectStore, error: Error): void; }
  export class R2ObjectStore implements ArchiveObjectStore { constructor(opts: { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string }); }
  export function historyArchiveEnabled(): boolean;            // HISTORY_ARCHIVE_ENABLED === 'true'
  export function archiveKeyPrefix(): string;                  // HISTORY_ARCHIVE_KEY_PREFIX ?? '' ('dev/' in Dev/beta)
  export function archiveSiteAllowlist(): string[] | null;     // HISTORY_ARCHIVE_SITE_IDS comma list, null = all
  export function yearRollupEnabled(): boolean;                // HISTORY_ARCHIVE_YEAR_ROLLUP === 'true'
  export function objectStoreFromEnv(): ArchiveObjectStore | null; // R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_HISTORY_BUCKET; null if any missing
  ```

- [ ] **Step 1: Write failing tests** — `memory-object-store.test.ts`: `put refuses an existing key` (second `put` rejects with `ObjectExistsError`); `getRange returns exactly the slice` (`put('k', Buffer.from('abcdef'))`, `getRange('k',2,3)` → `'cde'`); `getRange past the end throws ArchiveReadError`; `list yields keys under a prefix only`; `failNext makes the next call reject`. `config.test.ts`: `objectStoreFromEnv is null when any R2 var is missing`; `archiveSiteAllowlist parses '1, 2' to ['1','2'] and unset to null`.
- [ ] **Step 2: Run** `npm test -- --run src/lib/history-archive` → FAIL (modules missing).
- [ ] **Step 3: Implement.** R2 endpoint `https://{accountId}.r2.cloudflarestorage.com`, region `auto`. `put` sends `IfNoneMatch: '*'`, `ContentType: 'application/octet-stream'`, no `ContentEncoding`; map 412 to `ObjectExistsError`. `getRange` uses `Range: bytes={offset}-{offset+length-1}` and throws `ArchiveReadError` when the body length ≠ `length`. Wrap every SDK error in `ArchiveReadError` (reads) or rethrow (writes).
- [ ] **Step 4: Run** the tests → PASS. `npm run typecheck` clean.
- [ ] **Step 5: Commit** `feat(web): add archive object store interface, R2 client and fake`.

### Task 2: Archive object format

**Files:**
- Create: `src/lib/history-archive/archive-object.ts`
- Test: `src/lib/history-archive/archive-object.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface PackDay { dayStart: Date; payload: Buffer; payloadChecksum: string }
  export interface PackedEntry { dayStart: Date; offset: number; length: number; checksum: string }
  export function packArchiveObject(days: PackDay[]): { body: Buffer; entries: PackedEntry[] };
  export const FOOTER_BYTES = 16;
  export function parseFooter(tail: Buffer): { indexOffset: number; indexLength: number }; // throws on bad magic/version
  export function parseIndex(bytes: Buffer): PackedEntry[];
  export function monthKey(o: { prefix: string; siteId: string; year: number; month: number; rev?: string }): string;
  export function yearKey(o: { prefix: string; siteId: string; year: number; rev?: string }): string;
  export function newRevisionSuffix(): string; // 8 lowercase hex
  ```
- Layout (decided here): `[payload_0 … payload_n][index JSON UTF-8: [{"d":ISO,"o":int,"l":int,"c":hex}]][footer]`; footer = ASCII `PWHA` + u32 BE version `1` + u32 BE indexOffset + u32 BE indexLength. Days must be sorted ascending; `packArchiveObject` throws on unsorted or duplicate `dayStart`, and on a payload whose sha256 ≠ `payloadChecksum`.

- [ ] **Step 1: Write failing tests:** `round-trips entries through footer and index` (pack 3 days, `parseFooter(body.subarray(-16))` then `parseIndex(...)` equals `entries`); `each entry slice hashes to its checksum`; `refuses unsorted days`; `refuses a payload whose checksum does not match`; `monthKey pads month and appends rev` (`monthKey({prefix:'dev/',siteId:'s',year:2026,month:3,rev:'0a1b2c3d'})` → `'dev/v1/s/2026-03.0a1b2c3d.bin'`); `yearKey without rev` → `'v1/s/2026.bin'`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** per the layout above.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): add archive object pack format`.

### Task 3: Schema — pointer columns, constraint, tombstones, heal attempts

**Files:**
- Create: `db-migrations/20261129100000_history_archive_r2.sql`
- Modify: `src/lib/prototypes/compact-history-store.test.ts` (apply the migration twice in `beforeAll`, by suffix `_history_archive_r2.sql`)
- Modify: `src/lib/prototypes/compact-day-record.ts` (add the four columns to `EnergyDayRecord`)
- Test: `src/lib/history-archive/archive-schema.postgres.test.ts` (same private-socket harness pattern as `compact-history-store.test.ts`; add it to `scripts/test-compact-history.sh`)

**Interfaces:**
- Produces (SQL):
  - `EnergyDayArchive` columns `archive_bucket text`, `archive_object text`, `archive_offset integer CHECK (>= 0)`, `archive_length integer CHECK (> 0)`; all four null or all four set.
  - Replace `EnergyDayArchive_empty_record_check` so a non-empty day needs `payload IS NOT NULL OR archive_object IS NOT NULL` (codec/axis/checksum still required).
  - Partial index `EnergyDayArchive_archive_object_idx ON (archive_bucket, archive_object) WHERE archive_object IS NOT NULL`.
  - `ArchiveObjectTombstone(bucket text, object_key text, unreferenced_at timestamptz NOT NULL DEFAULT now(), delete_now boolean NOT NULL DEFAULT false, PRIMARY KEY (bucket, object_key))`.
  - `ArchiveHealAttempt(site_id text REFERENCES "Site"(id) ON DELETE CASCADE, day_start timestamptz, reason text CHECK (reason IN ('no_token','tesla_missing')), attempted_at timestamptz NOT NULL, PRIMARY KEY (site_id, day_start))`.
  - Trigger function `public.track_archive_object_refs()` AFTER DELETE OR UPDATE OF archive_object, archive_bucket OR INSERT, FOR EACH ROW: on the old pointer (DELETE/UPDATE), if no other row references `(bucket, object)`, upsert a tombstone with `delete_now = coalesce(current_setting('pwusage.archive_delete_now', true), '') = 'on'` (an existing row's `delete_now` is OR-ed); on the new pointer (INSERT/UPDATE), delete any tombstone for it.
  - RLS on both new tables; grants as in `20261007093013_compact_energy_history.sql`.

- [ ] **Step 1: Write failing tests** (`archive-schema.postgres.test.ts`): `rejects a non-empty day with no payload and no pointer`; `accepts a non-empty day with a pointer and null payload`; `rejects a partial pointer` (bucket set, offset null); `tombstones an object when its last row is deleted` (two rows on `k`; delete one → no tombstone; delete other → tombstone `('b','k', delete_now=false)`); `re-pointing tombstones the old object`; `re-referencing an object clears its tombstone` (delete row then insert a row with the same pointer in one transaction → no tombstone); `marks delete_now when the session flag is on` (`SET LOCAL pwusage.archive_delete_now='on'` then delete → `delete_now = true`); `migration applies twice`.
- [ ] **Step 2: Run** `bash scripts/test-compact-history.sh` → new tests FAIL.
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: Run** → PASS, and existing store tests still pass.
- [ ] **Step 5: Commit** `feat(db): add archive pointer columns, tombstones and heal attempts`.

### Task 4: Payload resolver and pointer-aware reads

**Files:**
- Create: `src/lib/history-archive/payload-resolver.ts`
- Modify: `src/lib/prototypes/compact-history-store.ts` (every payload SELECT; `readArchivedDays`; constructor)
- Modify: `src/lib/energy-repo-factory.ts` and other `new CompactHistoryStore(pool…)` sites only if the default argument is not enough
- Test: `src/lib/history-archive/payload-resolver.test.ts`; new cases in `src/lib/prototypes/compact-history-store.test.ts`

**Interfaces:**
- Consumes: `ArchiveObjectStore`, `ArchiveReadError`, `objectStoreFromEnv` (Task 1); columns (Task 3).
- Produces:
  ```ts
  export interface PointerColumns { payload: Buffer | null; payload_checksum: string | null; archive_bucket: string | null; archive_object: string | null; archive_offset: number | null; archive_length: number | null }
  export async function resolveArchivedPayloads<T extends PointerColumns>(rows: T[], store: ArchiveObjectStore | null): Promise<T[]>;
  export const POINTER_COLUMNS_SQL = 'payload_checksum,archive_bucket,archive_object,archive_offset,archive_length';
  // CompactHistoryStore constructor gains a 4th optional parameter: objectStore: ArchiveObjectStore | null = objectStoreFromEnv()
  ```
- Behaviour: rows with a payload pass through untouched. Rows with a pointer: throw `ArchiveReadError` if `store` is null or `archive_bucket !== store.bucket`; group by object; merge ranges whose gap is ≤ 4096 bytes into one `getRange`; fetch objects in parallel; verify each slice's sha256 equals `payload_checksum` (else `ArchiveReadError`); return copies with `payload` set. R2 I/O happens after the read transaction commits (do not hold a pooled connection across R2 calls) in `readSnapshot`, `readAggregateSnapshot`, `readScalarSnapshot` and `readArchivedDays`; `getLatest*` resolve the same way.

- [ ] **Step 1: Write failing tests** — resolver: `passes rows with a payload through without calling the store`; `fills payloads from one ranged GET for adjacent days` (spy counts 1 `getRange` for 3 adjacent days); `fails loudly when R2 errors` (`failNext('getRange')` → rejects `ArchiveReadError`); `rejects a slice whose checksum does not match`; `refuses rows from another bucket` (row bucket `pwusage-history-prod`, store bucket `pwusage-history-dev` → rejects, and the store saw no call). Store (postgres): `reads an archived day identically to its Postgres original` (write a day, read via `CompactHistoryReader`, move its payload into a `MemoryObjectStore` by packing and setting the pointer + `payload = NULL` in SQL, read again → `toEqual` the first read; same for `readSolarDays` and `readEnergyDays`); `readEnergyDays never returns an archived day as empty`.
- [ ] **Step 2: Run** unit + `bash scripts/test-compact-history.sh` → FAIL.
- [ ] **Step 3: Implement** the resolver and wire every payload SELECT (`detailColumns`, `readArchivedDays`' column list, latest fallbacks, edge-day paths) to add `POINTER_COLUMNS_SQL` and pass rows through `resolveArchivedPayloads`. Replace `a.status==='empty'||!a.payload` with `a.status==='empty'`.
- [ ] **Step 4: Run** → PASS; `npm run typecheck` clean.
- [ ] **Step 5: Commit** `feat(web): read archived day payloads from R2`.

### Task 5: Writes to archived days

**Files:**
- Modify: `src/lib/prototypes/compact-history-store.ts` (`reattributeArchiveChunk`, `updateUnchangedDay`, `replaceDay`)
- Test: new cases in `src/lib/prototypes/compact-history-store.test.ts`

**Interfaces:**
- Consumes: `resolveArchivedPayloads` (Task 4).
- Produces: `replaceDay(..., day: PreparedDay, pointer?: ArchivePointer)` where `export interface ArchivePointer { bucket: string; object: string; offset: number; length: number }`; with a pointer the row is inserted with `payload = NULL` and the pointer columns set.
- Behaviour: `reattributeArchiveChunk` resolves archived rows' payloads (inside its `FOR UPDATE` transaction; R2 latency is acceptable here, lock timeout is 3 s), and skips only `status === 'empty'`. If `prepared.payloadChecksum === row.payload_checksum` it calls `replaceDay` with the row's pointer; otherwise without (bytes land in Postgres, pointer cleared). `updateUnchangedDay` replaces `AND encode(sha256(payload),'hex')=$8` with `AND (payload IS NULL AND archive_object IS NOT NULL OR encode(sha256(payload),'hex')=$8)` (keeping `payload_checksum=$8`). A refetch that changes bytes takes the existing `replaceDay` path with no pointer.

- [ ] **Step 1: Write failing tests:** `re-attributes an archived day without moving its bytes back` (archived day, new tariff → row still has null payload, same pointer, new revision, new summaries; no tombstone); `an identical refetch of an archived day keeps its revision`; `a changed refetch of an archived day stores the payload in Postgres and drops the pointer` (and the object is tombstoned if it was the last reference).
- [ ] **Step 2: Run** `bash scripts/test-compact-history.sh` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): keep archive pointers through re-attribution and refetch`.

### Task 6: Archive a month (pack, put, verify, attach)

**Files:**
- Create: `src/lib/history-archive/archive-month.ts`
- Modify: `src/lib/prototypes/compact-history-store.ts` (add `attachArchivePointers`, `readMonthForArchive`)
- Test: `src/lib/history-archive/archive-month.postgres.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces:
  ```ts
  // CompactHistoryStore
  readMonthForArchive(siteId: string, monthStart: Date, monthEnd: Date): Promise<Array<{ dayStart: Date; revision: string; payload: Buffer; payloadChecksum: string; pointer: ArchivePointer | null }>>; // non-empty days, payloads resolved
  attachArchivePointers(siteId: string, entries: Array<{ dayStart: Date; revision: string; pointer: ArchivePointer }>): Promise<{ attached: number; skipped: number }>; // claimMutation lock; UPDATE ... SET payload=NULL, pointer WHERE revision matches; 'busy' → throws ArchiveBusyError
  // archive-month.ts
  export interface ArchiveCandidate { siteId: string; timezone: string; monthStart: Date; monthEnd: Date }
  export async function findArchiveCandidates(pool: Pool, now: Date, opts: { limit: number; siteIds: string[] | null }): Promise<ArchiveCandidate[]>; // one query; months with any non-empty row where payload IS NOT NULL, eligible by the 14-day rule in site tz; oldest first
  export async function archiveMonth(deps: { store: CompactHistoryStore; objects: ArchiveObjectStore; prefix: string }, c: ArchiveCandidate): Promise<{ key: string; attached: number; skipped: number }>;
  ```
- Behaviour: key is `monthKey` without `rev` when no row of that month already has a pointer to the plain month key; otherwise with `newRevisionSuffix()`. Pack every non-empty day of the month (payloads in Postgres plus already-archived ones resolved from their old object), `put`, `head` size === body length, `getRange` of one day (the middle entry) and verify its checksum, then `attachArchivePointers` for all days. Rows re-pointed away from an old object make the trigger tombstone it. If the plain key already exists (an orphan from an earlier failed run), the `put` raises `ObjectExistsError`; retry once under a revision key. A failure after a successful `put` but before attach leaves Postgres untouched and inserts a tombstone for the new key (`delete_now = false`), so Task 9's sweep deletes the orphan after 90 days.

- [ ] **Step 1: Write failing tests:** `archives a settled month and nulls its payloads` (31 days; afterwards every row has null payload, pointer to `v1/site/2026-01.bin`, and `CompactHistoryReader` output is unchanged); `findArchiveCandidates skips months inside the 14-day window` (now = 2026-02-13 site time → January not eligible; 2026-02-15 → eligible); `packs a DST month by site-local days` (America/Chicago, March 2026: 31 entries, the 2026-03-08 day spans 23 h); `skips rows whose revision changed after packing` (rewrite one day between `put` and `attachArchivePointers` via a store hook → `skipped = 1`, that row keeps its payload); `repacks a partly archived month under a revision key and tombstones the old object`; `retries under a revision key when an orphan holds the plain key` (pre-existing unreferenced plain key → object written to `v1/site/2026-01.<rev>.bin`, the orphan untouched); `does not attach when verification fails, and tombstones the new object` (`failNext('getRange')` → payloads untouched, tombstone for the written key).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): archive settled months of day records to R2`.

### Task 7: Heal before archiving, and re-auth refetch

**Files:**
- Create: `src/lib/history-archive/heal-before-archive.ts`
- Test: `src/lib/history-archive/heal-before-archive.test.ts` (unit, injected deps)

**Interfaces:**
- Consumes: `Importer.refetchDays` (`src/lib/importer/index.ts:206`), `createTeslaClientForSite` (as used in `src/lib/gap-heal.ts`), `ArchiveHealAttempt` (Task 3), `siteAuthRestoredSql()` (`src/lib/site-outage-sql.ts`).
- Produces:
  ```ts
  export interface HealDeps { pool: Pool; createClient(siteId: string): Promise<TeslaClient | null>; refetch(client: TeslaClient, siteId: string, days: DateWindow[], maxTimeMs: number): Promise<EnsureDataResult> }
  export async function healMonthBeforeArchive(deps: HealDeps, c: ArchiveCandidate, opts: { now: Date; maxTimeMs: number }): Promise<'ready' | 'budget'>;
  export async function findReauthRefetchDays(pool: Pool, opts: { limit: number; siteIds: string[] | null }): Promise<Array<{ siteId: string; days: DateWindow[] }>>;
  ```
- Behaviour: heal targets are site-local days of the month that are missing, `open` or `gapped`, excluding days with an `ArchiveHealAttempt` unless it is `no_token` and the site's `auth_restored_at` is after `attempted_at`. No client → upsert `no_token` for all targets and return `'ready'`. Otherwise `refetch` within `maxTimeMs`; if the result is incomplete because of time, return `'budget'` (record nothing for days not reached); afterwards record `tesla_missing` for targets still missing/gapped. `findReauthRefetchDays` returns archived-month `no_token` days whose site re-authorized after the attempt; the job refetches them (bytes land in Postgres via `replaceDay`; Task 6 repacks next run).

- [ ] **Step 1: Write failing tests:** `records no_token for every gap when the site has no client`; `refetches gaps and records tesla_missing for what Tesla could not fill`; `returns budget and records nothing for unreached days`; `skips days already attempted`; `retries no_token days after a re-auth`; `findReauthRefetchDays ignores tesla_missing`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): heal months before archiving and refetch after re-auth`.

### Task 8: Year roll-up

**Files:**
- Create: `src/lib/history-archive/rollup-year.ts`
- Test: `src/lib/history-archive/rollup-year.postgres.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 4, 6 (`readMonthForArchive`, `attachArchivePointers`).
- Produces:
  ```ts
  export async function findRollupCandidates(pool: Pool, now: Date, opts: { limit: number; siteIds: string[] | null }): Promise<Array<{ siteId: string; timezone: string; year: number }>>;
  export async function rollUpYear(deps: { store: CompactHistoryStore; objects: ArchiveObjectStore; prefix: string }, c: { siteId: string; timezone: string; year: number }): Promise<{ key: string; attached: number; skipped: number }>;
  ```
- Behaviour: eligible when the site-local year ended ≥ 14 days ago, and every non-empty day of the year (from the site's first record if it starts mid-year) has a pointer to a month key (not a year key), with no payload left in Postgres. Build the year object from the month objects (one full-range `getRange` per month object via the resolver), pack, put (`yearKey`, `rev` if the plain key is referenced), verify as in Task 6, attach. The trigger tombstones the month objects (normal 90-day delay).

- [ ] **Step 1: Write failing tests:** `rolls twelve month objects into one year object and tombstones them` (reads unchanged afterwards); `rolls up a first partial year from the site's first month`; `is not a candidate while any day of the year still has a Postgres payload`; `is not a candidate before January 15 of the next year (site time)`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): roll archived months up into year objects`.

### Task 9: Tombstone sweep, account deletion, privacy page

**Files:**
- Create: `src/lib/history-archive/sweep-tombstones.ts`
- Modify: `src/lib/account-deletion-repo.ts` (~line 189), `src/lib/site-repo.ts` `purgeOrphanedSites` (~line 642), and their callers to run the post-commit sweep
- Modify: `src/app/privacy/page.tsx` (processor list + deletion paragraph; bump the updated date)
- Test: `src/lib/history-archive/sweep-tombstones.postgres.test.ts`; extend `src/lib/account-deletion-repo` tests if present

**Interfaces:**
- Consumes: Tasks 1, 3.
- Produces:
  ```ts
  export const TOMBSTONE_DELAY_DAYS = 90;
  export async function sweepTombstones(deps: { pool: Pool; objects: ArchiveObjectStore }, opts: { now: Date; onlyDeleteNow?: boolean; limit: number }): Promise<{ deleted: number; skipped: number }>;
  ```
- Behaviour: select tombstones with `bucket = objects.bucket` and (`delete_now` or `unreferenced_at < now - 90 days`); for each, re-check in SQL that no `EnergyDayArchive` row references `(bucket, key)` — if one does, delete the tombstone and skip; else `objects.delete(key)` then delete the tombstone. Never touches tombstones of another bucket. Account deletion and `purgeOrphanedSites` run `SET LOCAL pwusage.archive_delete_now = 'on'` before their `DELETE FROM "EnergyDayArchive"`, then after `COMMIT` call `sweepTombstones({ onlyDeleteNow: true })` best-effort (log and continue on failure; the cron retries). Privacy copy (follow `docs/voice-and-terms.md`): add Cloudflare R2 as the store for archived energy history in the processors paragraph; state that archived history is deleted with the account and backup copies are removed within the backup window.

- [ ] **Step 1: Write failing tests:** `deletes delete_now tombstones immediately`; `waits 90 days for ordinary tombstones` (89 days → kept; 91 → deleted); `skips and clears a tombstone whose object is referenced again`; `never deletes another bucket's tombstones`; `account deletion marks the site's objects delete_now and removes them after commit`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**, including the privacy page change.
- [ ] **Step 4: Run** → PASS; `npm run lint` clean.
- [ ] **Step 5: Commit** `feat(web): delete unreferenced archive objects and purge on account deletion`.

### Task 10: Cron route, pg_cron job, manual script

**Files:**
- Create: `src/app/api/cron/archive-history/route.ts`
- Create: `src/lib/history-archive/run-archive-pass.ts`
- Create: `db-migrations/20261129100500_archive_history_cron.sql`
- Create: `scripts/archive-history.ts` (manual run: `npx tsx scripts/archive-history.ts --site <id> [--rollup]`)
- Modify: `README.md` (Configuration: R2 + `HISTORY_ARCHIVE_*` vars; Cron Jobs table)
- Test: `src/lib/history-archive/run-archive-pass.test.ts`, `src/app/api/cron/archive-history/route.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 6–9.
- Produces:
  ```ts
  export interface ArchivePassSummary { swept: number; reauthRefetched: number; monthsArchived: number; yearsRolledUp: number; stopped: 'done' | 'budget' | 'disabled' }
  export async function runArchivePass(deps: { pool: Pool; objects: ArchiveObjectStore; heal: HealDeps; prefix: string; now: () => Date }, opts: { siteIds: string[] | null; rollup: boolean; budgetMs: number }): Promise<ArchivePassSummary>;
  ```
- Behaviour: order is sweep → re-auth refetch → months (heal then archive, one `(site, month)` at a time) → year roll-ups (only if `rollup`), stopping new work once `budgetMs` (40 000) is spent. Route: `Bearer CRON_SECRET` as in `heal-gaps/route.ts`; `maxDuration = 60`; `withIoDeadline(50_000)`; returns `{ stopped: 'disabled' }` with 200 unless `historyArchiveEnabled()` and `objectStoreFromEnv()` is non-null; logs `cron.archive-history.started|completed|failed`. pg_cron: job `archive-history-trigger`, schedule `23 10 * * *` (10:23 UTC, clear of `:00/:15/:30/:45` and the 09:23 backup), same Vault-derived target pattern as `20261017203000_heal_gaps_cron.sql` with path `/api/cron/archive-history`. Dev and beta leave `HISTORY_ARCHIVE_ENABLED` unset, so the copied cron job is a no-op there; the manual script ignores the flag and uses `archiveKeyPrefix()`.

- [ ] **Step 1: Write failing tests:** `stops starting work after the budget`; `skips roll-ups unless enabled`; `honours the site allowlist`; route `rejects a missing bearer` (401) and `is a no-op when disabled` (200, `stopped: 'disabled'`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** route, pass, migration and script.
- [ ] **Step 4: Run** → PASS; lint + typecheck clean.
- [ ] **Step 5: Commit** `feat(web): schedule the history archive pass`.

### Task 11: Settled-month cache for `readEnergyDays`

**Files:**
- Modify: `src/lib/settled-solar-archive-cache.ts` (generalise the month cache; add the energy variant)
- Modify: `src/app/api/mobile/solar-history/route.ts:122,191`
- Test: `src/lib/settled-solar-archive-cache.test.ts` (extend), `src/app/api/mobile/solar-history/route.test.ts` (extend)

**Interfaces:**
- Produces:
  ```ts
  export async function readEnergyDaysWithSettledCache(params: { siteId: string; timeZone: string; from: Date; end: Date; changedSince: Date | null; limit: number; now?: Date; store?: CompactHistoryStore }): Promise<EnergyHistoryDay[]>;
  export function energyArchiveMonthTag(siteId: string, yyyyMm: string): string; // `energy-archive:${siteId}:${yyyyMm}`
  ```
- Behaviour: settled months (same rule as solar) are read whole through `unstable_cache` (30-day revalidate, tags `energy-archive:{site}` and the month tag, invalidated wherever `invalidateSettledSolarArchiveCache` is called today); unsettled months read directly. `changedSince` filtering (`fetchedAt > changedSince`) and `limit` apply after merging, oldest first, so results equal the direct read.

- [ ] **Step 1: Write failing tests:** `returns exactly what readEnergyDays returns for the same window and watermark`; `reads a settled month once across two calls`; `invalidation re-reads the month`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** and switch both route call sites.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `perf(web): cache settled months of energy history for the phone`.

### Task 12: Prod→Dev copy carries archive objects; Dev bucket sweep

**Files:**
- Create: `scripts/copy-dev-archive-objects.ts`
- Create: `scripts/export-dev-site-months.sql` (hand-run: psql vars `site`, `from`, `to`; writes the same CSVs as `export-dev-energy-data.sql` for that site and range, for rollout step 2)
- Modify: `.github/workflows/ci.yml` (verify-db job: new step after "Prune Dev Copy"; secrets `R2_ACCOUNT_ID`, `R2_PROD_READ_ACCESS_KEY_ID`, `R2_PROD_READ_SECRET_ACCESS_KEY`, `R2_DEV_ACCESS_KEY_ID`, `R2_DEV_SECRET_ACCESS_KEY`)
- Modify: `docs/dev-database-copy.md` (new section: archive objects, the sweep, the hand-run month export)
- Test: `scripts/copy-dev-archive-objects.test.ts` (unit with two `MemoryObjectStore`s and an injected query function)

**Interfaces:**
- Consumes: Task 1 stores.
- Produces: `export async function copyDevArchiveObjects(deps: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>; prod: ArchiveObjectStore; dev: ArchiveObjectStore }): Promise<{ copied: number; alreadyPresent: number; rewrittenRows: number; swept: number }>`.
- Behaviour: (1) distinct `archive_object` of rows with `archive_bucket = prod.bucket`; for each, `dev.head` → skip if present, else read the whole object from prod (`head` size, one `getRange`) and `dev.put`. (2) `UPDATE "EnergyDayArchive" SET archive_bucket = $dev WHERE archive_bucket = $prod`. (3) Sweep: `dev.list('')`, delete every key not referenced by any Dev row (including `dev/` keys). Refuses to run if `prod.bucket === dev.bucket`. The script fails the CI step on any error (the Dev copy is then known-bad, as with the other copy steps). If the R2 secrets are absent the step is skipped with a notice (archiving not yet enabled).

- [ ] **Step 1: Write failing tests:** `copies only objects missing from the dev bucket`; `rewrites copied rows to the dev bucket`; `sweeps dev keys no row references, including dev/ keys`; `refuses identical buckets`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** script, SQL export, CI step and doc.
- [ ] **Step 4: Run** → PASS; `npm run test:dev-copy:postgres` still passes.
- [ ] **Step 5: Commit** `ci: carry archive objects into the dev copy and sweep the dev bucket`.

### Task 13: Latency measurement script and docs

**Files:**
- Create: `scripts/measure-archive-latency.ts` (prints p50/p95 over 20 runs for: single-day ranged GET, one-month range from a year object, full year; uses `objectStoreFromEnv()` and a `--key` argument)
- Modify: `DesignDecisions.md` (new section: archive pointer model, conditional puts, trigger-driven tombstones and the 90-day delay, why no second copy)
- Modify: `TODO.md` (replace any history-storage entries with the rollout checklist below and the step-7 follow-up)
- Modify: `src/lib/history-archive/README.md` (final module map)
- Modify: spec status line to `Approved (2026-11-28)`

- [ ] **Step 1:** Write the script; run `npx tsx scripts/measure-archive-latency.ts --help` → prints usage.
- [ ] **Step 2:** Write the docs.
- [ ] **Step 3: Verify** `npm run lint && npm run typecheck && npm test -- --run && bash scripts/test-compact-history.sh` all pass.
- [ ] **Step 4: Commit** `docs: record the R2 archive design decisions and rollout`.

---

## Rollout (operational, after merge — not plan tasks)

Tracked in `TODO.md` by Task 13:

1. Create buckets and tokens in Cloudflare (prod RW, dev RW, prod read-only for CI); set Vercel env (Prod: R2 vars, `HISTORY_ARCHIVE_SITE_IDS=1000000000000001`; Dev/beta: dev-bucket R2 vars, `HISTORY_ARCHIVE_KEY_PREFIX=dev/`) and CI secrets.
2. Dev: load three complete Oakridge months with `export-dev-site-months.sql`, run `scripts/archive-history.ts --site 1000000000000001`, run `measure-archive-latency.ts`, and time `/api/mobile/solar-history` and the analysis route cold/warm. Bar: warm unchanged; cold year ≤ ~300 ms slower.
3. Prod: set `HISTORY_ARCHIVE_ENABLED=true` (Oakridge only), measure again, then `VACUUM FULL "EnergyDayArchive"` by hand.
4. Prod: `HISTORY_ARCHIVE_YEAR_ROLLUP=true`.
5. Prod: clear `HISTORY_ARCHIVE_SITE_IDS` (all sites), then `VACUUM FULL` again.
6. Follow-up: revisit the Dev copy's 45-day slice from measured dump sizes.
