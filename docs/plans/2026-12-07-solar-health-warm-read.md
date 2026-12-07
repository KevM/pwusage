# Solar Health Warm Read Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Time a warm Prod read of `/api/site/[id]/solar-analysis` and prove a read past the
7-day demand window queues a refresh, then record the evidence in `TODO.md`.

**Architecture:** No code changes. One natural authenticated read (owner opens Solar Health)
after Harrison's demand stamp expired (2026-12-07 20:12:30 UTC; still unchanged at 21:39 UTC)
both times the warm path and sets `next_check_at = now()`. Verification is Axiom
`request.completed` timing plus read-only Prod DB `SELECT`s and the `solar-analysis.refresh`
event the next pg_cron tick produces. Design:
[`2026-12-07-solar-health-warm-read-design.md`](./2026-12-07-solar-health-warm-read-design.md).

**Tech Stack:** Axiom MCP (`pwusage` events dataset), PostgreSQL via `psql` with the read-only
`SELECT`s below, `TODO.md`. No build/test run applies (docs-only branch); do not touch Prod
with writes.

---

### Task 1: Baseline state (already captured, re-confirm in one SELECT)

**Files:**
- Read-only: Prod `"SolarAnalysisSnapshot"` (Harrison `2252268092126997`)

**Step 1: Confirm the pre-read stamp**

```bash
URL=$(grep -m1 '^DATABASE_URL=' /Users/kevm/github/pwusage/cmd/next-app/.env.prod | cut -d= -f2-); URL=${URL#\"}; URL=${URL%\"}
psql "$URL" -X -v ON_ERROR_STOP=1 -At -F ' | ' -c "SELECT site_id, requested_at AT TIME ZONE 'UTC', next_check_at AT TIME ZONE 'UTC', lease_until, pg_column_size(result), result->>'computedAt' FROM \"SolarAnalysisSnapshot\" ORDER BY requested_at;"
```

Expected (at 21:39 UTC): `requested_at` = 2026-11-30 20:12:30, `next_check_at` =
2026-12-07 20:53:30 (due but gated), `lease_until` empty, `computedAt` = 2026-12-07T19:53:01Z
(last scheduled refresh, inside the window). If `requested_at` is newer than the Nov 30
stamp, someone already read past the window — skip to Task 3 and use that read's minute.

### Task 2: Trigger the post-window read (owner action)

**Step 1: Open Solar Health once** in the web app or iOS app (signed-in session for Harrison)
and note the minute (UTC). Do not open it repeatedly; one read is the experiment. Client-side
timing is not needed — Axiom records the server duration.

### Task 3: Time the warm read in Axiom

**Step 1:** Query Axiom (`pwusage` dataset), `saveResults: true` so the handed-back link opens
the stored snapshot:

```apl
['pwusage'] | where _time between (datetime(2026-12-07T20:12:00Z) .. now())
| where route == "/api/site/[id]/solar-analysis" and event == "request.completed"
| project _time, status, durationMs
```

Expected: one row, `status` 200, `durationMs` roughly the Nov 30 ballpark (998/1013 ms).
Step 2: If no row appears within a few minutes, check the read actually reached Prod
(wrong environment/build) before concluding anything.

### Task 4: Confirm the queue signature in Prod DB

**Step 1:** Re-run Task 1's `SELECT` after the read (can be immediate).

Expected: `requested_at` ≈ the read minute and `next_check_at` ≈ the read minute (the
past-window branch of `recordSolarAnalysisDemand`); `next_check_at` far in the future with an
unchanged value would mean the read landed inside a window (wrong stamp) — stop and diagnose.

### Task 5: Confirm the triggered refresh publishes

**Step 1:** Axiom, `saveResults: true`:

```apl
['pwusage'] | where _time between (datetime(2026-12-07T20:12:00Z) .. now())
| where event == "solar-analysis.refresh"
| project _time, durationMs, data | take 5
```

Expected: no refresh between 20:12 UTC and the read minute (expiry gate held — the 19:53 UTC
refresh was the last scheduled one), then one refresh at the next cron tick (:03/:13/:23/:33/
:43/:53) with `data.saved = true` and duration ~28 s. Wait up to ~15 minutes from the read.

**Step 2:** Re-run Task 1's `SELECT` again.

Expected: `result->>'computedAt'` newer than the read minute, `lease_until` empty,
`next_check_at` ≈ refresh time + 1 hour, `requested_at` still the read minute.

### Task 6: Record the evidence in TODO.md and commit

**Files:**
- Modify: `TODO.md` ("Cached reads in Prod" item)

**Step 1:** Mark the item `[x]` with a dated evidence note in the sibling item's format:
checked date, Axiom `durationMs` + status for the warm read, DB queue signature
(`requested_at`/`next_check_at` at the read minute), triggered refresh time/duration/`saved`,
and confirmation that no scheduled refresh ran after expiry before the read. Delete the
"in flight" lines added with the design commit.

**Step 2: Commit**

```bash
git add TODO.md
git commit -m "docs: check off the Prod solar-analysis warm-read item"
```

If any of Tasks 3–5 fails its expectation, stop: do not edit `TODO.md` as checked; diagnose
from the Axiom/DB evidence and bring a fix design back before changing code.
