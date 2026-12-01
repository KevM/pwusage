# Solar analysis: per-cycle Savings checkpoints and year-at-a-time reads

Status: built (2026-12-01) · branch `perf/solar-analysis-years`

## Why

The solar-analysis cron (`solar-analysis-service.ts`, 45 s I/O deadline, Vercel Hobby 60 s cap) reads
every stored day and runs Savings over all of them in one `savings_evaluate` call whenever the
snapshot revision changes. Axiom, last 7 days, Harrison (1,101 days): `durationMs` ≈ 36.7 s, of which
`healthMs` ≈ 20.7 s (one recomputed year; settled years are already cached in `health_years`),
`savingsMs` ≈ 10.4 s (≈ 3.5 s a year) and `daysReadMs` ≈ 2.9 s. History-to-install (#516) brings sites
with up to 8 years, which would put Savings near 28 s and the read near 8 s, over the cap.

## Goals

- Every invocation stays under ~30 s for 8+ years; the long first run spreads over invocations.
- The published Savings (cycle, year, lifetime, payback) is bit-for-bit what `savings_evaluate` gives
  over all days.
- Days are read a year at a time and only for years with work to do; settled years come from the
  year day files when one matches its rows.
- A partial result is never published as complete.

## What crosses a boundary in Savings

Read from `SavingsCalculator` and `SavingsScenarioFlows`:

| Input | Scope | Where it goes |
| --- | --- | --- |
| A billing cycle's priced costs, counted/estimated days and per-day status | Days in `[cycle.start, cycle.end)` plus the battery state entering the cycle | Per-cycle cache entry |
| Fixed-rate battery scenario (`batteryFixed`) | **Simulated state carries from day to day**, from the first day with battery flow (or the owner's Powerwall install day) | Carried as `(startDay, stateWh)` from cycle to cycle |
| Cycles crossing Jan 1 (billing day ≠ 1) | Whole cycle | Unit is the cycle, never split |
| Cycle / year / lifetime / since-install figures, coverage gaps, estimated days | Sums and merges over cycle results | Finish step |
| Rate growth (`RateGrowth.measure`) | Timeline + first stored day + now | Finish step |
| Payback (paid-to-date, projection, solar decline, battery fade) | Cycle results + system costs + measured aging | Finish step |

Bucket costs are not linear in days (`BillPricing.costs` prices each bucket's net energy) and
floating-point sums depend on order, so a partial year cannot be merged into a cycle without changing
the result. The cycle is the smallest exact unit.

## Design

### Core (PWUsageCore, shared with iOS)

- `SavingsScenarioFlows.build(days:battery:batteryStartOverride:carry:)` returns the scenarios and the
  battery carry after the last day. `build(days:…)` without a carry is unchanged.
- `SavingsCalculator.priceCycles(_:scenarios:actual:reference:now:)` returns one
  `SavingsCycleResult` per cycle (costs, counted days, estimated days, day statuses as calendar-day runs).
- `SavingsCalculator.report(cycleResults:…)` builds the `SavingsReport` from cycle results.
  `compute(…)` is now `priceAllCycles` + `report`, so iOS and the server share one path.
- `SavingsCalculator.cycles` and `SavingsCalculator.priceRun(days:cycles:carry:battery:rates:)`
  (`SavingsCalculator+Runs.swift`) price a run of cycles, one cycle at a time with the carry between them.
- Wasm bridge: `savings_cycles` (the cycle list), `savings_price_run` (days of a run of cycles +
  carry in → per-cycle results and carries) and `savings_finish` (cycle results → the
  `savings_evaluate` response). `savings_evaluate` stays as the reference the tests compare to.

### Cache keys

One query per refresh returns a digest per site-local month over the rows used
(`day_start`, `status`, `expected_slots`, `payload_checksum`, else `checksum`, else `revision`,
`fetched_at`), from the first day with samples. No payloads, about 100 rows for 8 years.

- **Savings cycle** (`SolarAnalysisSnapshot.savings_cycles`, read only when the revision changed):
  `sha256(SAVINGS_CACHE_VERSION, pricing key, cycle start/end, digests of the months it overlaps,
  carry in)`. The pricing key is the timeline without `systemCosts`/`reattribution`/`currency`, the
  billing day and the Powerwall install date (it sets the battery start). Each entry stores its result,
  carry out and compute time.
- **Health year** (`health_years`): the per-day digests read from samples become the year's month
  digests (`HEALTH_YEAR_CACHE_VERSION` 2, so every year recomputes once). A null output records a
  year with no usable solar samples so the next run can move past it.

Because the carry is part of the key, an older change re-prices later cycles only while the
simulated battery state differs. Keys are computed before any day is read, so a day changing during
a run can only make a key stale (a recompute later), never attach old numbers to a new key.
Savings uses the raw flow slots and resolves prices from the timeline, so re-attribution alone does
not change a cycle's output. Changes to the timeline used for pricing invalidate the matching key.

### Reading days

A year loader (`src/lib/solar-analysis-history.ts`) keeps at most two site-local years in memory and loads a year only when a health year
or a Savings cycle needs it. A year with a `SiteDayYearFile` row whose digest matches its rows
(`readCurrentYearFiles`) is read from R2 (one GET, sha-256 checked, gunzip, `/days` JSON, which already
holds the exact `flowSlots` both Savings and Solar Health use). Otherwise, or on any read error, it
falls back to `readEnergyHistoryDays` for that year.

### Budget

`SOLAR_ANALYSIS_WORK_BUDGET_MS` defaults to 25 s from the start of the refresh. A health year or a Savings run (the dirty
cycles starting in one calendar year) starts only if its estimate (last measured time, else a default)
fits, or if the invocation has made no progress yet. Savings can price one cycle during the grace
period after Solar Health completes. When work remains, the worker saves both caches, logs
`solar-analysis.checkpoint`, and makes the site eligible after `CHECKPOINT_RETRY_SECONDS` for a later
cron tick. The published snapshot and revision stay as they were. If the inputs change during a run,
the worker keeps the caches and discards the computed snapshot.

### Logging

`solar-analysis.refresh` and `.checkpoint` add `savingsCyclesComputed`, `savingsCyclesCached`,
`savingsCyclesTotal`, `savingsFinishMs`, `healthFinishMs`, `yearLoads`, `yearFileLoads`, `yearFileBytes`,
`yearFileMs`, `yearReaderLoads` and `digestMs`.

### Migration

`20261201130911_solar_analysis_savings_cycles.sql` adds `SolarAnalysisSnapshot.savings_cycles JSONB`
(nullable, idempotent). Existing `health_years` entries miss once (version 2 keys) and recompute under
the budget.

## Measured (local Postgres harness, Apple silicon)

`solar-analysis-service.postgres.test.ts` seeds 5-minute days with seasonal solar, an evening peak, a
Powerwall from mid-2019, missing days and gapped days, a two-season TOU plan with a rate change, a fixed
comparison plan starting mid-2018 and billing day 17. Settled months are archived and settled years
have year files. Savings and timings (ms), old = one read of every day + `savings_evaluate`:

| History | Cycles | Old read + Savings | New cold refresh | Unchanged rows, revision changed | One day changed in 2021 |
| --- | --- | --- | --- | --- | --- |
| 1 year | 13 | 413 | 358 | 11 | — |
| 3 years | 37 | 1,183 | 1,158 | 207 | — |
| 8.7 years | 106 | 2,921 | 2,604 | 237 | 410 (2 cycles re-priced, 1 year read) |

Every published Savings equals the old path exactly. With a 1 ms budget the 8.7-year site finishes
in 9 invocations (at most 12 cycles each) with the same result. The cycle cache is ≈ 570 B a cycle
(60 KB for 8.7 years), read only when the revision changed. The harness bypasses Solar Health and
weather. The production duration target remains to be validated after rollout. Vercel ran Savings ≈ 10× slower than this
machine (Harrison: 10.4 s for 37 cycles), so a cold 8-year Savings (≈ 26 s there) spreads over two
invocations and a normal day prices one or two cycles (≈ 0.3 s each).

## Not done

- Faster Solar Health for the current year (≈ 20 s on Vercel). It is recomputed whenever today's data
  changes and sets the floor of a refresh.
- Splitting the current cycle further. Only the open cycle is re-priced on a normal day.

## Risks

- The battery carry is compared exactly. After an old day changes, later cycles re-price until the
  simulated state lands on the same double; that can run to the present. It is correct, only slower,
  and the budget spreads it over invocations.
- The history backfill moves the first day back every few runs, so Savings re-prices from there each
  time until the backfill ends.
- `holidayDates` lists only this year and next, so every cycle re-prices once when the year rolls over
  (spread over invocations by the budget).
