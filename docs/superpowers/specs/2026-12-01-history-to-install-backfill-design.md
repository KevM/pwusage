# History back to install: server-side backfill

Status: implemented behind `HISTORY_BACKFILL_ENABLED` (off by default).
Related: `2026-11-28-day-record-r2-archive-design.md`, `2026-11-29-day-records-route-design.md`,
`2026-11-30-day-year-files-design.md`.

## Problem

ROI/Payback and Solar Health want every day since install, priced under the plan in effect that day.
The server only fills older history on demand:

- **Onboarding import** (`history-onboarding-service.ts`, `onboard-history` pg_cron every 5 min) walks
  back from today only until the solar layout is found or `MAX_DAYS_BACK = 365`.
- **iOS `SiteDeepHistory`** POSTs `/api/site/[id]/days` in 60-day slices; `planMissingWindows` picks the
  missing windows. It runs only while the app is open on that screen.
- **Web `DataSyncer`** heals the range being viewed.
- **`heal-gaps`** (every 2 h) heals the trailing 14 days of recently used sites.
- **Archive pass heal** (`healMonthBeforeArchive`) fills missing days inside months that already have an
  inline row, and never before the site's first stored day. Re-auth refetch retries given-up days.

Nothing walks a site back to install. `Site.history_backfill_from` (the first-real-data boundary) has no
writer since the migration script that set it was deleted in #230.

### Audit (Dev DB = Prod copy, 2026-12-01, read-only SELECTs)

| | value |
| --- | --- |
| Sites | 90 (53 with at least one stored day, 37 with none) |
| Stored day records | 7,444 (410 still inline) |
| Days between install and the oldest stored day, sites with data | 44,177 |
| Missing days between the oldest stored day and today, sites with data | 5,364 |
| Days install → today, sites with no records | 39,758 |
| Sites already back to install | 7 (Harrison: installed 2023-11-14, `history_backfill_from` 2023-11-29) |
| Prod `EnergyDayArchive` + `EnergyDaySummary` | 16.8 MB for 7,444 days = **≈ 2.25 KB per archived day** |
| Prod database / Dev database | 83 MB / 74 MB |

Most sites hold 6–12 months, often with holes; several were installed in 2018–2021.

## Decision

A **separate, budgeted, resumable pg_cron job**, `/api/cron/backfill-history`, every 10 minutes. It does
not share the archive pass's 40 s budget: that pass already does sweep, heal, archive, roll-up and year
files once a day, and backfill needs many short runs.

Each run:

1. **Gates** (any one stops the run with a `stopped` reason, before any Tesla call):
   - `HISTORY_BACKFILL_ENABLED !== 'true'`, or the archive is disabled / R2 unconfigured → `disabled`.
     Backfilled payloads must reach R2, or they stay inline and eat the Supabase quota.
   - Dev-marked database (`pwusage_env.environment`, the bucket guard's marker) → `dev-database`. Dev
     copies also have scrubbed Tesla tokens, so this is a second fence, not the only one.
   - `pg_database_size` above `HISTORY_BACKFILL_MAX_DB_MB` (default 220) → `db-size`.
   - More than 1,500 settled days still inline (payload not yet in R2) → `archive-backlog`. The archive
     pass drains them; backfill resumes when it has.
2. **Candidates**: up to 6 sites with a timezone, a connected Tesla account not inside its
   `tesla_history_retry_after`, at least one non-empty day record, a rate plan, an unfinished
   `SiteHistoryBackfill` row (or none yet) whose `next_attempt_at` has passed, optionally limited to
   `HISTORY_BACKFILL_SITE_IDS`. Least recently run first, so every site gets turns.
3. **Per site** (at most 15 Tesla days and 20 s, and the run stops starting sites at 35 s): walk the
   cursor `checked_from` (site-local date; starts at today − 14, the heal-gaps window) back in 31-day
   slices toward `siteHistoryStart(installed, history_backfill_from)`.
   - `planMissingWindows(slice)` empty → move the cursor without any Tesla call. Already-covered
     history (internal gaps included) is skipped cheaply; settled empty days are never re-planned.
   - Otherwise `Importer.ensureDataForRange(slice, { maxWindows, maxTimeMs })` under the site import
     lock; when it reports the slice complete, move the cursor.
   - Busy import lock → try next run. No tokens / auth error → retry in 24 h. 429 → set the user's
     `tesla_history_retry_after` and skip that user's other sites this run. None of these move the
     cursor. A slice that fails three runs in a row is skipped: the cursor moves past it, but its days
     have no record and stay unverified.
4. **First-real-data boundary**: the walk ends at the history start, or once the 60 days directly below
   the oldest day with samples all hold `empty` records, which are days Tesla actually answered with
   nothing. Skipped days have no record, so they never count. At the end, if any day between the cursor
   and `started_from` (where the walk began) still has no record, the walk goes back to `started_from`
   and retries, at most twice and 6 h apart. Covered slices cost no Tesla call, so a revisit refetches
   only the skipped days. The oldest day with samples, when later than install, is written to
   `Site.history_backfill_from` (only ever moved later) only when every day below it was verified:
   either all records down to the history start, or the confirmed empty run. A site that still has
   unverified days after its revisits finishes as `finished-unverified`, and those days stay reachable.
   This matters because `/days`, the year manifest and archive heal all start at that boundary, so a
   wrong boundary would hide real history for good.
5. **Log**: one `cron.backfill-history.completed` event per run: `sitesTouched`, `daysFilled`,
   `sitesFinished`, `stopped`, and per-site `{ siteId, outcome, daysFilled, checkedFrom }` (event fields go
   under `data` in Axiom, #512).

Backfilled months then take the ordinary path with no special cases: an inline month becomes an archive
candidate (heal → pack → R2), roll-up folds it into its year object, and the year's `SiteDayYearFile`
digest changes so the year file is rebuilt. To drain at backfill speed, the archive pass moves from daily
to hourly (20 months per pass ≈ 600 days/hour of capacity).

### Tariffs for backfilled days

`CompactHistoryStore.writeDay` resolves `TariffTimelineRepo.resolveTariffForDate` for the day's site-local
date: the plan whose `TariffEffectivePeriod` covers that day, else the most recent ended plan before it,
else the earliest plan. A backfilled 2021 day is therefore priced under the 2021 plan when the user has
entered it (rate-plan Q&A or AI prompt), and under their earliest known plan otherwise. Adding or editing
a past plan later queues the existing re-attribution job (`tariffs/reattribute`), which rewrites the
attribution of archived days too. A site with no plan at all is not a candidate (`writeDay` needs one).

### iOS

No change. `SiteDeepHistory` already downloads settled years from year files first and POSTs `/days`
only for what the files lack. The POST fill stays as the fallback for sites still being walked, paused
(no tokens) or excluded (no records before the user opened the app).

### Sites with no day records

Not backfilled. 37 sites (≈ 40k days) have never written a record: their owners never used the app after
signing in, or their connection is gone. They start once any record exists (onboarding or the today
refresh), which keeps quota for users who use the app.

## Estimates

- **Days to fetch**: ≈ 49.5k (44.2k before the oldest day + 5.4k holes) for the 53 sites with data.
- **Tesla calls**: two per day (energy history + SOE, in parallel) ≈ 100k calls, plus a token refresh
  per site run when needed. Settled empty days are asked once.
- **Supabase**: ≈ 2.25 KB per archived day (row + summaries + index) ≈ **110 MB per database**. Since
  [day-row-footprint](./2026-12-01-day-row-footprint-design.md) an archived day is ≈ 1.5 KB, so ≈ 74 MB per
  database and ≈ 305 MB of the shared 500 MB.. The Dev
  copy carries full history, so the shared quota grows ≈ 220 MB: from ≈ 157 MB (Prod 83 + Dev 74) to
  ≈ 380 MB of 500. The `db-size` gate (220 MB per database) stops it before Prod alone crowds the quota;
  inline payloads (≈ 2.8 KB per day) are bounded by the backlog gate to ≈ 4 MB.
- **R2**: ≈ 2 KB per day ≈ 100 MB, plus superseded month and year objects for 90 days.
- **Time**: ≈ 2–3 s per Tesla day, 15 days per site run, 35 s per run ≈ 12–15 days per run; 144 runs a
  day ≈ 1,700–2,100 days a day ⇒ **about 25–30 days** for everything, sites interleaved, a year of one
  site in ≈ 25 of its turns. The first runs also sweep already-covered history at no Tesla cost.

## Rollout

1. Merge (migration creates `SiteHistoryBackfill`, schedules the job, makes the archive hourly).
2. Prod env: `HISTORY_BACKFILL_ENABLED=true`, first with `HISTORY_BACKFILL_SITE_IDS=<one site>`; watch
   `cron.backfill-history.completed` and the archive pass for a day, then clear the allowlist.
3. Never set it on Dev/beta (the dev marker refuses anyway).

## Risks

- **Quota**: Dev copies the whole history, doubling the cost. If the shared 500 MB gets tight, lower
  `HISTORY_BACKFILL_MAX_DB_MB`, or trim the Dev copy to recent years.
- **Tesla limits**: one 429 pauses that user for the advertised retry period; per-site caps keep a run
  from hammering one account.
- **Wrong install dates** (e.g. a 2016 date on a site whose data starts in 2024): the confirmed 60-day
  empty run ends the walk. A real outage of 60+ days, which Tesla answers as empty, would also end it
  early. Data before the outage stays reachable through iOS `/days` fills, because the boundary is the
  oldest day with samples.
- **Year churn**: a year being backfilled month by month is rolled up and its year file rebuilt several
  times; old objects are tombstoned and swept after 90 days.
