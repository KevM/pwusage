# Settled years as downloadable day files

Status: built (2026-11-30) · follows the R2 archive's deferred option B
([2026-11-28-day-record-r2-archive-design.md](./2026-11-28-day-record-r2-archive-design.md)) and the
`/days` route ([2026-11-29-day-records-route-design.md](./2026-11-29-day-records-route-design.md)).

## Why

iOS wants years of 5-minute history on the device for solar analysis and payback. Today every
older day comes through a Vercel function. Deep history (`SiteDeepHistory`) walks back in 60-day
`POST /api/site/[id]/days` slices. For a stored day each slice is still a Postgres query, one R2
ranged read, a decode of every day, and about 4.3 KB of JSON per day (about 1 KB gzipped). Eight
years is about 50 function runs, each decoding the same settled bytes it decoded for the last
phone. Settled years almost never change, so they can be decoded once and handed out as a file.

## Goals

- A settled site-year is decoded once, on the archive cron, into one gzipped file of `/days` day
  records. Phones download it straight from R2 through a short-lived signed URL.
- The wire format is the API's day-record JSON (`dayRecordJson`), never the storage codec.
- A file is never served once any day in its year has changed.
- Deep history skips the server fill for days a year file already covers and asks Tesla only
  for days the server doesn't hold.

## Non-goals

- The 365-day bootstrap sync. That window is mostly the current year, which isn't settled, and
  it overlaps last year by a varying number of days. It keeps `/days` paging and `changedSince`.
  Year files help where history is long: deep history and payback.
- Month files for the current year. The current year stays on `/days`.
- Changing the archive objects, codec or pointer model.

## Anti-goals

- A route only the phone uses. The manifest is `GET /api/site/[id]/days/years`, beside `/days`,
  with the same cookie or bearer auth, so the web can use it too.
- Tying clients to storage. The file holds `/days` day records. Clients never see archive objects.
- Serving a stale file. A listed file must match the database at the moment it's listed.
- A URL that reaches another site's file or lasts long enough to share.

## Why not just bigger `/days` pages

The simpler step would be larger GET pages, for example 366 days, for ranges that are all
archived. Decoding isn't the bottleneck: `DesignDecisions.md` measures about 0.13 ms a day, so
about 50 ms a year, well inside the 60 s cap. Larger pages would still cost, for every phone and
every re-sync, a function run per year, a Postgres read of every row's metadata, and about
1.5 MB of JSON per year served through Vercel. Deep history also runs the fill's import planning
for every slice. The year file does the decode, the serialization and the metadata read once per
site-year on the cron. Each later read is a plain R2 GET: R2 downloads are free, and the read
uses no function and no Supabase egress. That costs one table, one cron step and one small route.
Bigger pages would only cut the request count, so the year file is the better first PR.

## Design

### The file

- Key: `{HISTORY_ARCHIVE_KEY_PREFIX}v1/{siteId}/days/{yyyy}.{sha16}.json.gz`, where `sha16` is the
  first 16 hex digits of the file's SHA-256. Keys are content-addressed and written with
  create-only puts, as archive objects are. A key never changes its bytes, so a signed URL either
  returns the listed bytes or a 404.
- Body: gzip (level 9, header mtime 0, so the same days give the same bytes) of
  `{"version":1,"timeZone":…,"year":2025,"days":[dayRecordJson…]}`, oldest first. These are
  exactly the stored days `/days?changedSince=…` would return for that year. There are no
  `missing` entries: a date that isn't in the file isn't stored.
- `Content-Type: application/gzip`, with no `Content-Encoding`, so nothing between R2 and the
  phone inflates it. The phone checks the SHA-256 of the bytes it downloads.

### When a year gets a file

A site-year qualifies when it ended at or before the site midnight 14 days ago (the archive's
settled rule) and every non-empty day in it is archived: a pointer and no Postgres payload. So
building a file reads R2, not Postgres payloads, and adds no database egress beyond row metadata.

### Staleness: a digest of the year's rows

Each file row stores `source_digest`: an md5, computed in SQL, over the year's rows in day order.
Each row contributes `day_start`, `status`, `payload_checksum`, `fetched_at` and, for `empty` days,
the settled flag that drives `final` (it depends on the owner's `auth_restored_at`). Those are
every input to `dayRecordJson` except the decoder itself, which is covered by
`YEAR_FILE_SCHEMA` in the digest. A heal, a refetch, a re-import, a re-auth refetch or a
deletion changes the digest. Re-attribution keeps the samples, the checksum and the fetch time,
and the JSON doesn't include rate periods, so it doesn't change the file and doesn't need to.

- **Serving:** the manifest computes the current digests in the same query that reads the file
  rows. It lists only years whose stored digest matches. A file whose year changed is never
  listed, whichever path changed it, and no writer has to remember to invalidate it. Days not
  covered stay on `/days`.
- **Rebuilding:** the cron's candidates are qualifying years with no file row for this bucket,
  or with a different digest. The builder reads the digest, reads and encodes the days, puts the
  object, then upserts the row only if the digest is still the one it started from (checked in
  SQL in the same statement). If a day changed mid-build, the row isn't written and the next run
  rebuilds. Then every key under `…/days/{yyyy}.` that the row doesn't reference is deleted,
  which also clears orphans from a crash between the put and the upsert. Publishing and cleanup each
  hold a per site-year transaction advisory lock (transaction-scoped because Supavisor runs in
  transaction mode), cleanup runs only after the publish commits, and a second pass that finds the
  lock held skips the year. So
  overlapping passes can't interleave one builder's cleanup with another's publish and leave a
  row pointing at a deleted object. A phone holding a URL to a superseded key gets a 404 and
  falls back.

### Table

`SiteDayYearFile (site_id → Site ON DELETE CASCADE, year, bucket, object_key, sha256, bytes,
day_count, source_digest, built_at)`, primary key `(site_id, year, bucket)`, with RLS like every
table. `bucket` keeps Dev rows that were copied from Prod from ever signing a Prod key: the
manifest only lists rows for its own store's bucket. Account and site deletion already purge every
key under `v1/{siteId}/`, which covers `days/`. The Prod→Dev copy
(`scripts/copy-dev-archive-objects.ts`) copies each prod-bucket row's object to `dev/{key}` in the dev
bucket (the folder Dev's manifest signs), repoints the row, and drops any row whose prod object is
gone. Its end sweep counts Dev-bucket rows as references, so beta serves the same years as Prod
once Prod's cron has built them.

### Manifest: `GET /api/site/[id]/days/years`

```jsonc
{ "version": 1, "timeZone": "America/Chicago", "historyStart": "2018-03-02",
  "expiresAt": "2026-11-30T18:05:00.000Z",
  "years": [ { "year": 2024, "version": "<source digest>", "sha256": "…", "bytes": 312345,
               "days": 366, "url": "https://<account>.r2.cloudflarestorage.com/…?X-Amz-Expires=300…" } ] }
```

- Auth: `verifySiteAccess(id)`, so 401 without access and 404 for an unknown site. The rows are
  selected by that site id, so a URL can only name that site's keys in this environment's
  bucket. `Cache-Control: private, no-store`.
- URLs are SigV4 presigned GETs valid for 300 s. The client downloads at once and asks again
  for a new manifest if a link expires.
- `historyStart` is the fill's own rule (installation or the backfill boundary, whichever is
  later). With it, deep history knows where to stop without a fill.
- Without R2 configured, or when no years qualify, the answer is `years: []`, and the client
  uses `/days` exactly as before.

### Cron budget

The archive pass runs year files last, after month archiving and year roll-ups. A build starts
only with 10 s of budget left, at most 10 a pass. One build is one ranged GET (a year object, or
up to 12 month objects), a decode of about 365 days, about 1.5 MB of JSON, gzip, one put, one list
and a few deletes. That's a few seconds, so the first fill-in of every site-year is spread over
daily runs: about 150 site-years at 10 a run take about two weeks. After that a run only finds
years whose digest changed. Candidates come from one query over row metadata, which reads no
payloads.

### iOS

- **Contract** (`PWUsageCore/SharedModels/SiteDayYearFiles.swift` ⇄
  `cmd/next-app/src/lib/day-year-files-contract.ts`): the manifest and the file body. The body
  reuses `SiteDayRecord` and its slot-count check.
- **Download** (`SiteDayYearFileLoader`): fetch the manifest, skip years whose `version` the store
  already merged, download each new file over a cookieless ephemeral `URLSession`, check
  `bytes` and SHA-256, gunzip (`PWUsageCore` `Gzip`, header parse plus raw DEFLATE), decode,
  and merge into `SolarHistoryStore` without moving the `changedSince` watermark. The store
  remembers each year's merged version and its `final` dates. A non-final day, for example an
  empty day after Tesla re-authorization, is merged but not covered, so deep history keeps asking
  the fill for it, as the server's import planning still retries it. The file stays an exact
  mirror of `/days`, and when the day settles the digest changes and the next version covers it.
- **Deep history:** before walking, the run loads year files once. A slice whose every date is in
  a covered year and present in the file advances without a fill. A slice with a date the file
  lacks still posts the fill, and the server skips every day it already stores, so Tesla is asked
  only for those dates. A failed manifest or download falls back to the fills, as today.
  `historyStart` from the manifest lets the walk stop at the start without a fill.

## Sizes and egress

Measured per day: about 4.3 KB of `/days` JSON, about 1 KB gzipped, and 1.4–1.8 KB stored.

- A year file is about 365 × 1 KB, roughly 350–400 KB gzipped. Oakridge's three years are
  about 1.1 MB in R2. At 53 sites with about 2–3 settled years each, that's under 60 MB of R2,
  well within the free tier.
- Phone download for eight years: about 3 MB in 8 GETs, plus one small manifest call, compared
  with about 50 function runs today. R2 downloads are free. Vercel serves only the manifest
  (under 2 KB).
- Supabase: a manifest is one aggregate query over the site's row metadata, and it returns one row
  per year, not per day. The cron reads row metadata and R2 bytes, never Postgres payloads.

## Risks

- **Merge race.** If a past-year day changes between a manifest and a download, and a `changedSince`
  sync has already stored the newer day, the merge could put back the older bytes. That window is
  seconds, and it needs a heal of a settled year. It heals itself: the change alters the year's
  digest, the next cron run rebuilds the file under a new version, and the phone merges that
  version on its next deep-history run.
- **R2 outage.** Downloads fail and deep history falls back to the fills, which read R2 too.
- **First fill-in.** Year files appear over about two weeks. Until then, deep history falls back
  to the fills.
