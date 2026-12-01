# Battery hold Live Activity delivery (plan Task 5)

Delivery sends each registered Live Activity the latest state of its battery
hold through the Apple Push Notification service (APNs). Since November 2026 it
runs inside the Battery Saver cron, `/api/cron/restore-reserve`, right after the
hold check: `runBatteryHoldCron` (`battery-hold-cron-service.ts`) checks every
active hold first and then delivers with whatever remains of the 55-second plan,
so a slow or failing Apple endpoint can never delay a restore, and each check's
update goes out in the same run. If the check used up the budget, delivery is
skipped (`cron.activity-delivery.skipped`) and the next run sends it.

Code: `cmd/next-app/src/lib/battery-hold-apns.ts` (APNs client and payload),
`battery-hold-activity-delivery-service.ts` (one delivery pass), and the
claim/acknowledge methods in `battery-hold-activity-repo.ts`.

## What a run does

1. **No credentials → nothing.** Without `APNS_KEY_ID`, `APNS_TEAM_ID` and
   `APNS_PRIVATE_KEY` the route returns `status: "unconfigured"` before touching
   the database or Apple.
2. `reconcileBatteryHoldActivities()` (2 s, never throws) copies hold state into
   each registration's desired snapshot and expires/prunes old rows.
3. One claim statement takes up to 50 due rows (`FOR UPDATE SKIP LOCKED`, a
   120-second lease), terminal snapshots first. It re-gates `apns_environment`
   with `allowedApnsEnvironments()` and rechecks current access
   (`User.is_active`, site owner or admin). Ineligible rows are skipped and left
   for expiry. **No claimed rows → no Apple connection** (`status: "idle"`).
4. Each claimed version is sent over one HTTP/2 session per APNs environment,
   8 requests at a time, with a 4-second deadline per request. No new request
   starts after 15 seconds; unattempted rows are released without an attempt
   counted. Every attempt is awaited and the sessions are closed before the
   response. There is no background loop.
5. Owner-conditioned bookkeeping, with a 2 s budget per write:

| APNs result | Row effect |
| --- | --- |
| 200 (accepted) | `delivered_version` advances to the version sent; `current`, or `ended` with the token cleared for a terminal snapshot. A newer desired version stays `pending`. If the app rotated the token mid-send, nothing advances and the same version goes to the new token next run. |
| `Unregistered`, `ExpiredToken`, `BadDeviceToken`, `DeviceTokenNotForTopic`, any 410 | `disabled`, token cleared, unless the app rotated the token mid-send (then only the claim is released). |
| 429 `TooManyRequests`, 5xx, timeout, transport | Backoff: 1 min doubling to 30 min; 5xx waits at least 15 min (Apple's guidance). |
| Provider-token or topic errors (`InvalidProviderToken`, `ExpiredProviderToken`, `Forbidden`, `TopicDisallowed`, …) | Surfaced: route returns **503** with `credentialFailure`, `console.error` names the reason, the rest of that environment is released for this run, and the attempted row backs off (5 min doubling). |
| Other 4xx (`PayloadTooLarge`, `BadPriority`, …) and unbuildable snapshots | Logged as errors and retried after 30 min; expiry eventually retires the row. |

A completion from a worker whose claim lapsed changes nothing. A stale or
duplicate completion releases the claim but leaves backoff alone. A run that
dies mid-way leaves its rows `pending`; the lease lapses and the next run takes them.

**Accepted is not delivered.** A 200 means APNs accepted the request. The device
may be offline, the activity dismissed, or the token about to be reported
`Unregistered`. The row state `current` and the summary's `accepted` count mean
exactly that. Delivery to a phone is verified on devices in Task 6.

**A new terminal version skips backoff.** `syncDesired` clears `next_attempt_at`
when the snapshot becomes terminal, and a failure racing such a version doesn't
reimpose it, so the end is sent on the next run. Non-terminal monitoring
updates keep the backoff; they arrive every 5 minutes and would otherwise defeat it.

**Logs and storage.** Tokens, signing material and APNs response bodies are
never logged or stored. `last_error` holds only Apple's reason string
(`[A-Za-z]{1,64}`), `http_<status>`, or a local tag (`timeout`, `transport`, …).
Database errors are logged with `activityErrorTag`.

## Payload contract (content-state schema 1)

`event: "update"` (priority 5, outside the hourly ActivityKit budget) while the
hold is active; `event: "end"` (priority 10) with the final state once it is
restored or cancelled. The APNs `timestamp` is the snapshot's data time
(`max(created_at, monitoring.checked_at, restored_at)`), not the send time, so an
older version delivered late can't replace a newer one. Updates carry
`stale-date = next_check_at + 10 min`. `apns-expiration` is the registration's expiry.
The app applies the same rule to the content it sets itself; before the first
check (no `nextCheckAt`) it uses the activity's start + 15 min (one check
interval) + 10 min, so a Live Activity that never receives a push still turns stale.

`content-state` keys are camelCase and dates are **seconds since
2001-01-01T00:00:00Z**, because ActivityKit decodes with Swift's default
`JSONDecoder` (`Date` = `timeIntervalSinceReferenceDate`):

```json
{ "schema": 1, "holdId": 7, "status": "active", "mode": "auto", "phase": "load_running",
  "originalReserve": 20, "targetReserve": 100, "estimatedLoadW": 7200,
  "startedAt": 813751200, "safetyExpiresAt": 813780000, "checkedAt": 813752102,
  "nextCheckAt": 813753000, "endedAt": null, "restoreReason": null, "cancelledObservedReserve": null }
```

Optional keys added to schema 1 (older payloads omit them; apps that predate
them ignore them): `sampledAt` (when `homeLoadW` was measured),
`baselineLoadW` (the home load an Auto hold measures a job against: the load
when it started, or the quieter load in the two hours before when a job was
already running at the start), `homeLoadW` (the current
home load), `peakLoadW` (highest load since the start) and `batteryPercent`
(the battery's charge, 0–100, unrounded).

Where the figures come from: every check (Auto and timer) reads Tesla's
`live_status` through `refreshLiveStatus`, with a 2-minute cache and a 4-second
budget, so a dashboard read from moments earlier is reused through its
cross-instance claim but the previous check's reading never is. With a reading,
`homeLoadW` is its `load_power`, `sampledAt` its `timestamp`, and
`batteryPercent` its `percentage_charged`; `peakLoadW` is the larger of the
history peak and the live load. Without one (failure, timeout, or a cached
reading older than 2 minutes), `batteryPercent` is `null` and the load figures
fall back to the latest five-minute history sample, as before. Phase and
`estimatedLoadW` always come from history, so a history outage still reads
`waiting_for_data`. Timer holds read no history: they send the live load and
charge only, with `baselineLoadW` and `peakLoadW` `null`.

At hold start, `parkBattery` writes a first monitoring snapshot from the
`live_status` it already reads (phase `watching` for Auto, `timer` for timer),
so the app's first content state and the first push carry real figures.

The stored `BatteryHold.monitoring` JSON uses snake_case: `battery_percent`,
`live_at` (Tesla's measurement time; equal to `sampled_at` when the load is
live), alongside `sampled_at`, `baseline_load_w`, `home_load_w` and
`peak_load_w`.

`phase` is passed through from the monitor (`restoring` included). Task 6 owns
how "active with a restore in progress" is presented.

## APNs key setup

1. In the [Apple Developer portal](https://developer.apple.com/account/resources/authkeys/list)
   (team `6HQGHHRK87`), go to **Certificates, Identifiers & Profiles → Keys → +**.
2. Name it (for example, "PWUsage APNs") and enable **Apple Push Notifications
   service (APNs)**. Under Configure, choose **Sandbox & Production** so one key
   serves TestFlight/App Store builds and Xcode development builds. Continue and
   register.
3. **Download `AuthKey_<KEYID>.p8`.** Apple lets you download it only once. Store
   it in your password manager; don't commit it.
4. Note the 10-character **Key ID** shown with the key, and the Team ID `6HQGHHRK87`.
5. Confirm the App ID `fm.rodeo.pwusage` has the **Push Notifications**
   capability. Task 6 adds the entitlement and ActivityKit to the app; the
   server needs nothing more.

## Vercel environment variables

| Variable | Value |
| --- | --- |
| `APNS_KEY_ID` | The 10-character Key ID |
| `APNS_TEAM_ID` | `6HQGHHRK87` |
| `APNS_PRIVATE_KEY` | The full `.p8` PEM, including the BEGIN/END lines. Real newlines or `\n` escapes both work. |
| `APNS_BUNDLE_ID` | Optional; defaults to `fm.rodeo.pwusage`. The topic is `<bundle id>.push-type.liveactivity`. |

From `cmd/next-app` (Vercel stores Production and Preview values as sensitive by default):

```bash
vercel env add APNS_KEY_ID production --value "<KEYID>" --yes
```

```bash
vercel env add APNS_TEAM_ID production --value "6HQGHHRK87" --yes
```

```bash
vercel env add APNS_PRIVATE_KEY production --yes < ~/path/to/AuthKey_KEYID.p8
```

Repeat with `preview` instead of `production` to let beta send **sandbox**
pushes to Xcode builds. Beta can never send production pushes:
`allowedApnsEnvironments()` allows production only when
`VERCEL_ENV === 'production'`, both at registration and again at claim time,
and the dev database copy deletes every `BatteryHoldActivity` row
(`sanitize-dev-copy.sql`). Redeploy after changing variables. Without them,
the route stays a no-op.

## Schedule and rollout

Migration `20261123141448_battery_saver_cron_merge_and_cron_prune.sql` removed
the separate `battery-hold-activity-delivery-trigger` (every 5 minutes at :02,
:07, …, from `20261015124607_battery_hold_activity_delivery_cron.sql`) and runs
`restore-reserve-trigger` every 5 minutes instead of 15. The job calls the route
only while there is work: an active hold, an activity row with an unsent update
(`pending`) or a live registration (`current`) whose hold may have ended without
a sync, or a row due to expire or be pruned. Idle, it makes no Vercel call. A
manual stop therefore waits at most 5 minutes, as before, and monitor updates go
out in the same run instead of about 2 minutes later.

The route allows 60 s and pg_net 65 s. Without the APNs variables delivery is a
no-op inside the run. To pause Battery Saver checks and delivery together:
`SELECT cron.unschedule('restore-reserve-trigger');`. The migration test
(`battery-hold-cron-postgres.test.ts`) runs the job's command against stand-ins
for pg_cron, Vault and pg_net to prove when it calls the route.

## Tests

- `npx vitest --run src/lib/battery-hold-apns.test.ts`: JWT (ES256, kid/iss/iat,
  30-minute reuse), payload compatibility, headers, endpoints, response
  classification, deadlines and reconnects, against a local HTTP/2 mock.
- `src/lib/battery-hold-activity-delivery-service.test.ts`, `battery-hold-cron-service.test.ts`
  and the `restore-reserve` route test:
  no-op paths, backoff, credential surfacing, bounded parallelism and budget,
  and no tokens or keys in logs.
- `npm run test:hold:postgres` (local disposable Postgres): claim conditions,
  environment gate, access recheck, overlap, owner-conditioned advance-only
  acknowledgement, mid-delivery desired state, terminal backoff bypass, invalid-
  and rotated-token handling, lease recovery. End to end against a mock APNs:
  update then end, accepted vs delivered, transient and authentication failures,
  overlapping runs, and ten holds × three phones against failing and hung Apple
  endpoints. A concurrent monitor run finishes normally, in its usual time.
