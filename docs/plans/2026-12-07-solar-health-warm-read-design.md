# Solar Health warm read in Prod — design

Date: 2026-12-07. Branch: `chore/solar-health-warm-read`.
TODO item: "Cached reads in Prod" under "Server Solar Health, Savings, and Payback" in
[`TODO.md`](../../TODO.md).

## Question

`GET /api/site/[id]/solar-analysis` has served only two reads in Prod (2026-11-30, 998 ms and
1013 ms per Axiom `request.completed`), so the warm read on the current deploy is untimed, and
nobody has watched a read land *after* the demand window expires. The item asks to (1) time a
warm read in Prod and (2) check that a read past the window queues a refresh.

## How the pieces work today

- Route (`cmd/next-app/src/app/api/site/[id]/solar-analysis/route.ts`): DB-checked `site_auth`
  session + site membership, then in parallel `readSolarAnalysis` (one `SELECT result`) and
  `recordSolarAnalysisDemand`. Response is the stored snapshot (Harrison: 8,409 bytes).
- Demand (`solar-analysis-repo.ts`): updates at most once an hour. If the previous
  `requested_at` is more than 7 days old, the read also sets `next_check_at = now()`; otherwise
  `next_check_at` is untouched and only `requested_at` moves (extending the window).
- Queue: the `solar-analysis-trigger` pg_cron job (ticks at :03/:13/:23/:33/:43/:53) calls the
  cron route only when a row is due (`next_check_at <= now()`, lease free) and still within the
  7-day demand window. A refresh takes ~28 s, then reschedules `next_check_at` 1 hour out
  (`RECHECK_SECONDS`).
- Harrison's row on 2026-12-07: `requested_at` 2026-11-30 20:12:30 UTC (the TODO's stamp),
  `next_check_at` 2026-12-07 16:13 UTC, no lease. Scheduled refreshes therefore run at roughly
  16:13/17:13/18:13/19:13 UTC and self-terminate: the 20:13 check falls outside the window.

## Approach

One natural, post-window read does both halves of the item:

1. **Before 20:12:30 UTC on 2026-12-07, nobody opens** the web Bill/Solar Health panels or the
   iOS Solar Health screen for Harrison. Any read resets `requested_at` and extends the window
   7 days, spoiling the experiment. (Scheduled refreshes are harmless; they never touch
   `requested_at`.)
2. **After 20:12:30 UTC**, the owner opens Solar Health once (web or iOS, existing signed-in
   session — no cookie sharing, no hand-written Prod writes) and notes the minute.
3. **Verify**, in order:
   - Axiom `pwusage`: `request.completed` with
     `route = /api/site/[id]/solar-analysis` at that minute → status and server `durationMs`
     (the warm-read timing; Nov 30 baseline 998/1013 ms).
   - Prod DB, read-only `SELECT`: `requested_at` and `next_check_at` both ≈ the read minute —
     the past-window queue signature. A within-window read would leave `next_check_at` alone.
   - Axiom + DB: the next `solar-analysis.refresh` (due at the next cron tick, ≤ ~10 min away,
     ~28 s run, `saved: true`), `result` timestamp/bytes updated, lease cleared. Also confirm
     no refresh ran between window expiry (~20:13 UTC) and the read — expiry really does stop
     scheduled work.

## Success criteria

- Warm read returns 200 in roughly the Nov 30 ballpark (~1 s server-side).
- DB shows the queue signature above, followed by a published refresh.
- TODO item is marked checked with the dated evidence (timing, queue, refresh), matching the
  sibling "Scheduled refresh in Prod" entry's format.

Any failure (slow read, no queue, refresh error) stops the line: diagnose from Axiom/DB
evidence on this branch and design a fix before changing code.

## Out of scope

- Code changes unless the check fails.
- A Postgres test for `recordSolarAnalysisDemand` — it currently has none (the route test
  mocks it). Worth adding someday; the Prod pass is the stronger evidence today, and the
  local harness (`scripts/test-compact-history.sh`) is heavy for a one-SQL-function pin.
- Timing scripts or Axiom dashboards/monitors for this route.
