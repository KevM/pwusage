# Server-owned solar setup (iOS parity)

Date: 2026-11-28. Status: draft for approval.

## Why

A site's solar setup lives in two places. The web stores it on the server, in one `SiteSolarLayout`
row per site. iOS stores it per account on the phone and syncs it through iCloud. So a site set up on
the web is not set up on iOS, and the reverse. Each member of a shared home sets it up separately. And
detection and onboarding use the phone's battery and stall when the app is closed.

After this work, the server is the one place a site's home location, manual layout, detected layout and
history onboarding live. iOS reads and writes them through the existing site routes, and shows the
server's detection results and onboarding progress.

## Goals

- A location or layout saved on the web appears on iOS for the same site, and the reverse.
- Every member of a shared home sees the same setup.
- A phone keeps its location, manual layout and detected layout after the upgrade.
- Onboarding finishes with the app closed, because the server runs it.
- iOS no longer detects layouts or runs onboarding.

## Non-goals

These separate projects keep working, fed from the server through a cache adapter (below), and their
calculations do not move: the solar forecast (Open-Meteo plane-of-array and correction), Solar Health,
Savings, and the full-history download (`SiteDeepHistoryStore`).

## Anti-goals

- A phone loses its setup on upgrade, or one member's upload overwrites another's newer server value.
- iOS polls in the background, or more than onboarding progress needs while the screen is open.
- A parallel `/api/mobile/...` copy of a site route.

## Facts this design rests on (checked 2026-11-28)

- **Auth already works.** iOS sends the `site_auth` cookie (`MobileAuthService`) to
  `/api/site/[id]/...`. `verifySiteAccess` reads it. `isCrossOriginRequest` allows a request with no
  `Origin` header, and URLSession sends none. Smart Shift Jobs (PR #476) reached the same conclusion and
  added an "iOS request shape" route test. No auth changes are needed.
- **Prod data:** 90 sites, 1 `SiteSolarLayout` row, 2 `SiteHistoryOnboarding` rows, 1 site with more
  than one member. Nearly all setups exist only on phones, so the one-time upload is the main path.
- **Detector version mismatch.** The server stamps `CURRENT_SOLAR_DETECTOR_VERSION = 1`, but the Wasm
  is compiled from PWUsageCore, where `SolarLayoutDetector.version = 2`. The server is stale.
- **History is already on the server.** On-device onboarding filled days through
  `POST /api/mobile/solar-history`, so `EnergyDayArchive` already holds those days. Server onboarding for
  an upgraded site re-audits stored coverage and skips them.
- **Privacy turnaround.** On 2026-11-01 the location was deliberately taken off the server (TODO.md,
  "Automatic solar forecast"). `HomeLocationSheet` and `SolarSystemView` still promise "saved on this
  device and in your iCloud". With this change the location is stored on the server and visible to
  every member of the home.

## Decisions

### 1. Auth

No change. iOS calls the existing routes with its cookie and sends no `Origin`. Each route gets a test
for the iOS request shape (JSON body, no `Origin`, cookie auth), modeled on #476. If #476 lands first,
reuse its test helper.

### 2. Field match and contract

| iOS (`SolarLayoutRecord` etc.) | Server (`SiteSolarLayoutRow`) | Rule |
| --- | --- | --- |
| `location: SolarHomeLocation` (lat, lon, source) | `latitude`, `longitude`, `locationSource` | Same four sources. The server rounds (`roundCoord`), and iOS adopts the coordinates the server returns and never compares them with its own rounding. JS `Math.round` and Swift `.rounded()` differ on negative half-values. |
| `locationSetAt`, `detectedAt`, `attemptedAt`, `manualSetAt` | same, ISO 8601 | iOS decodes ISO 8601 with fractional seconds. |
| `result: DetectedSolarLayout` | `result: DetectedSolarLayoutDTO` | Same JSON (the Wasm serializes the Swift type). Contract test: decode a server fixture in core. |
| `detectorVersion` | `detectorVersion` | **Fix:** set the server constant to 2, and add a test that pins it to `SolarLayoutDetector.version` in the Swift source the Wasm is built from. This avoids rebuilding the committed `.wasm`. A migration restamps rows already saved as 1. |
| `resultLocation` | `resultLatitude`, `resultLongitude`, `resultLocationSource` | Mapped into the adapter's `SolarHomeLocation`. |
| `manualLayout: ManualSolarLayout` | `manualLayout` | **Shape differs.** iOS `installDate: Date` ↔ server `installMonth`/`installYear`; the mapping uses the site's time zone, day 1. The server gains optional `id` (UUID string) on systems and faces and keeps them, so editing on a second device keeps each system's and face's identity. iOS gives a missing id a deterministic UUID derived from the site, the indices and a hash of the content, so it stays the same across fetches. The iOS editor enforces the server limits: 1–10 systems, 1–20 faces, labels up to 80 characters, panel and inverter ranges. |
| status derived from `result` | `status` (`pending`, `detected`, …) | The adapter still derives `MobileSolarLayoutResponse` with `SolarLayoutRecord.response`, unchanged. |
| owed reveal (`SolarLayoutOwedReveals`) | `revealOwed` | See 5. |
| onboarding (`SiteHistoryStatus`, day ledger) | `onboarding`, `storedHistory`, `presentation` | iOS decodes the server's `presentation` phase, counts, `days`, `effectiveLayout` and `wedgeAzimuthRange90`. iOS keeps its own wording and maps each phase to its existing copy. |

The wire types go in PWUsageCore (`SolarLayout/ServerSolarSystem.swift`, as Decodable structs), with
a fixture-based decode test against JSON produced by the server's route tests, so the two halves
can't drift.

### 3. One record per site: conflict rule for the upload

The upload goes through one new route, `POST /api/site/[id]/solar-layout/import`. It is a conditional
merge, not a copy of PUT: plain PUT always overwrites, while the upload must never overwrite. Per field
group, in one transaction (`SELECT … FOR UPDATE`):

- **Location.** Applied only when the server has none. A phone never uploads an `estimated` location
  (those were admin-seeded and the server can estimate again).
- **Manual layout.** Applied only when the server has none and `manual_set_at` is null. A layout the
  server cleared on purpose is not brought back.
- **Detected result.** Applied only when all of these hold:
  - the server has no usable result when the upload is usable (status `detected`, confidence `high` or
    `medium`, at least one plane); a non-usable upload (a stale `failed` or `not-enough-history`)
    applies only over a null `result`, so it never replaces a newer server attempt;
  - the uploaded `resultLocation` equals the server's location after server rounding (the one just
    applied counts);
  - the uploaded `detectorVersion` equals the server's current version;
  - the result passes validation (plane bounds, 1–3 planes, status enum, bounded `reasons`, `YYYY-MM-DD`
    days, confidence `high`, `medium` or `low`).

  An uploaded usable result never sets `reveal_owed`, since it was not found just now.

Each group is validated on its own. An invalid group is dropped and the valid groups still apply; the
response lists the dropped ones in `rejected: { location?, manualLayout?, result? }` with the validation
message. Only a body that is not a JSON object is a 400. Server detection never downgrades a usable
result: a failed or non-usable detection at the same coordinates only moves `attempted_at` and
`detector_version`, and `reveal_owed` turns true only on the transition from no usable result to a usable
one. This is what keeps an uploaded medium-confidence result from being replaced by an early checkpoint.

When two members upload, the first to reach the server wins each group. The second gets the server's
values back and adopts them. Uploads are infrequent and phones can't tell which setup a person
considers right, so newest-wins among phones is not worth a timestamp contest. The response is the
same body as `GET solar-system`, plus `applied: { location, manualLayout, result }` and `rejected` for
logging. Write and import responses carry the same `ETag` as the GET for the same rows (computed over the
body without `applied` and `rejected`).

The route is safe to retry. Repeating the same upload is a no-op once the first succeeds, because every
branch only writes into empty fields.

The route also calls `HistoryOnboardingRepo.ensureActive` for the site, even when nothing was applied.
Today server onboarding starts only on a location save or a `step` call, so without this a site that
was set up only on a phone would never onboard while the app is closed. When a location is applied, it
reactivates onboarding the same way the location PUT does (`reactivateForLocationChange`). An empty
body is valid and only activates onboarding without writing a row.

### 4. Moving existing data (one-time upload)

This section describes the migration shipped in phase (b). Phase (d) retires it on iOS. The server
route stays available for phase (b) and (c) builds.

- **When:** after an authorized site list installs, for every site the account has (not only the
  selected site), once per account and site. A site with no local record sends an empty body, which
  starts server onboarding.
- **What:** the local store's record. If the local store has none, iOS does a one-time read of iCloud
  through the existing `SolarLayoutCloudSync` fetch path. This covers a reinstalled phone.
- **Marker:** `SolarSetupUploadLedger` (per account and site, excluded from backup) records
  `uploadedAt` only after a 200 response. A 4xx (a body that is not a JSON object) is logged and marked
  done, so a bad record never loops; a group listed in `rejected` is logged and not retried; transport
  errors and 5xx retry on the next activation.
- **After confirmation**, iOS stops reading the local record store and iCloud for that site and reads
  only the server cache. The local files stay on disk until PR (d) deletes them, so a failed release
  can be rolled back.
- **Detected layout:** uploaded, not re-detected. Re-detecting would decode about a year of
  `EnergyDayArchive` payloads per site (about 1.3 MB of egress each) and run the Wasm fit inside the
  60-second Hobby limit, for a layout we already have. PR (a) measures one Wasm detection on Harrison
  and records the time in this spec.
- **Measured 2026-11-29** (Dev, Harrison, Wasm in Node; `scripts/measure-solar-system-egress.ts`): 44 stored
  days (12,675 samples) detect in a median 320 ms of 5 runs (first run 699 ms with Wasm start-up). Scaled
  linearly to 365 days that is about 2.7 s, far under the 30 s line, so upload-not-redetect stands for the
  egress it saves (about 1.4 MB read per site) rather than for the time. The read of the 44 days took about
  1.0 s, about 8.4 s scaled to a year, so a year of detection would take about 11 s in total.
- **CloudKit:** this release stops syncing (no subscriptions, no uploads) and keeps only the one-time
  read. A later release (PR d) removes the code, the entitlement and the local files.

### 5. Reveal

Use the server's single per-site `reveal_owed` flag with `GET solar-system?ackReveal=1`; the first
member to watch the reveal uses it up for everyone (owner's choice, 2026-11-28). iOS sends `ackReveal=1`
at the moment the old code marked a reveal seen: the house starts to rise, a skip, or immediately under
Reduce Motion. The banner shows "Found your solar system" while `revealOwed` is true. `SolarLayoutOwedReveals`
and `SolarLayout-reveals.json` are deleted in PR (c). Debug's Replay Reveal becomes local-only: it
replays without touching the server flag.

### 6. Onboarding

- iOS stops calling `POST /api/mobile/solar-history` for fills. The fill route stays for now (the
  server onboarding uses the importer directly); delete its fill branch only if nothing else calls it.
- **Nudge:** only while Solar System or the banner is on screen, the phase is loading or waiting, and the
  server's `next_attempt_at` has passed: `POST onboarding/step` at most once a minute. A 529 sets the
  next nudge after `Retry-After`. The server's lease and lock remain the real throttle.
- **Progress:** while watching an active onboarding, refresh `solar-system` every 30 s with
  `If-None-Match`. Otherwise read it on screen appearance and foreground, at most once per 5 minutes.
  No background tasks.
- **Delete** (PR c): `SiteHistoryOnboarding*`, `BackgroundSiteHistoryOnboarding` and its
  `BGProcessingTask` identifier, `SiteHistoryDayLedger`, `SiteHistoryOnboardingStore`, the backoff and
  throttle code, `PWUsageAPI.fillSolarHistory`, `BackgroundSolarLayoutDetection`,
  `SolarLayoutDetectionRunner`, and the core `SiteHistoryCheckpoints`, but only if the Wasm bridge no
  longer needs it; the bridge compiles PWUsageCore, so the detector and checkpoint logic **stay in core**
  for the server. Debug's "Forget onboarding progress" becomes a call to `onboarding/restart`.

### 7. Database egress

- `GET solar-system` gets a weak ETag, a hash of the serialized body, and answers 304 on a matching
  `If-None-Match`. The database work per request is three small reads (two rows by primary key, the account retry time) and one aggregate row,
  all small, so the 304 mainly saves response bytes and the phone's decoding. PR (a) measures the
  database bytes to confirm this.
- **Measure** in PR (a) on the Dev database (positive dev marker), using the socket byte count from the
  cron egress method: bytes per 200 and per 304 for a year-long Harrison history. Estimate monthly
  egress for 90 sites at the cadence above and record it here.
- **Measured 2026-11-29** (Dev, Harrison, dedicated client, socket `bytesRead`, 20 iterations after a
  warm-up): the four database reads behind `readSolarSystemRows` cost a median 3,382 bytes per request
  (min and max equal). A 304 saves response bytes only; the database bytes are the same. Estimated monthly
  egress, 90 sites x 30 days, each site assumed to be in the named state every day: watching (40 reads a day
  for a 10-minute session at 15 s) 365 MB; foreground (12 reads a day) 110 MB; both summed 475 MB as an upper
  bound. Watching only happens during an active onboarding (days to weeks per site), so the real figure
  is a small fraction of that; but one site watching all month is about 4 MB.
- **Cadence ruling (2026-11-29):** the watch refresh moves from 15 s to 30 s. That still shows each
  nudge's result, since the nudge runs once a minute, and it halves the watching estimate (about 183 MB
  if every site watched every day). The binding limit is Supabase's 5 GB of monthly egress (the 500 MB
  quota is database size). A realistic mix, with about 10% of sites onboarding on a given day plus
  foreground reads, is about 130 MB a month, roughly 3% of that limit.
- **iOS cache** (`ServerSolarSystemCache`, app-group file per account and site): the last body and its
  ETag. Forecast, Solar Health, Savings and deep history read it synchronously through the adapter.

### The adapter

`ServerSolarLayoutRecords` (an actor in `State/Solar/`) replaces `SolarLayoutRecordStore` for readers.
It exposes `record(scope:) -> SolarLayoutRecord?` built from the cached server row, and `response(...)`
through the unchanged `SolarLayoutRecord.response`. Writes (`setLocation`, `setManualLayout`, clears)
call the PUT and DELETE routes and replace the cache with the response. Callers in
`DashboardCoordinator+HomeLocation`, `+ManualLayout`, `+SolarLayout`, `SolarHealthModel` and
`DashboardCoordinator+RateCountry` move to it. The pure mapping (server row to `SolarLayoutRecord`,
manual-layout conversion, upload plan) goes in PWUsageCore with tests. Transport and observable state
stay in the app.

### Demo mode

`DemoSession` and `DemoSolarHealth` feed the adapter from fixtures and never call the network. Demo
fixtures gain a `solar-system` JSON body.

### Copy

Following `docs/voice-and-terms.md`, the two iCloud strings change to say the location is rounded to
about 1 km and saved with your home, so everyone with access to it shares it.

## PR stack

- **(a) Server contract.** Detector version from Wasm; optional manual ids; `solar-layout/import`;
  `solar-system` ETag/304; iOS-shape route tests; egress and Wasm-timing measurements in this doc.
- **(b) iOS read/write + upload.** Core wire types and mapping; `ServerSolarLayoutRecords` and its cache;
  writes through the routes; upload ledger; reveal ack; progress UI from the server; iCloud sync stopped
  (except the one-time read); copy change; demo fixtures.
- **(c) Remove on-device detection and onboarding.** The deletions in 6, Periphery clean. See
  "Decisions made while building (c)" for what stayed and why.
- **(d) Remove CloudKit:** code, entitlement, local layout files and upload. See "Decisions made while
  building (d)".

Each PR: TDD on both sides, web lint/typecheck/test/build, iOS `lint.sh`, zero warnings,
`run-core-tests.sh`, `run-tests.sh`, Periphery after deletions. Folder READMEs, the `ARCHITECTURE.md`
domain table, `docs/plans/2026-11-02-history-onboarding-design.md` (mark the on-device job superseded)
and `TODO.md` are updated in the same PRs.

## Decisions made while building (b)

- Install month/year are mapped with the device calendar: iOS has no site time zone, and the editor already normalizes with it.
- `presentation.teslaRetryAfter` was added so iOS can say "Tesla is limiting requests". "Starts while pwusage is open" became "Starts soon" on both apps.
- The cache lives in Application Support (excluded from backup), not the app group, because no extension reads it.
- Until a site's upload is confirmed, readers fall back to the phone's local record when the server cache is empty.
- The upload ledger marks a site only after the server's copy is kept locally; a 4xx is marked done and followed by a refresh.
- CKSyncEngine still keeps its database subscription even with automatic sync off; nothing uploads, and PR (d) removes CloudKit.
- Demo mode uses an in-memory offline solar setup API so demo saves keep working without network.
- iOS test schemes pin language en / region US (the iOS 27.2 simulator defaults to en_001, which formats USD as "US$").

## Decisions made while building (c)

- `PWUsageAPI.fillSolarHistory` stays. Server onboarding stops at one year, and the user's load of older history
  (`SiteDeepHistory`, a non-goal that keeps working) still fills the years before that through the fill route.
  Onboarding no longer calls it.
- The older-history walk starts through core `SiteDeepHistoryStart`: just below the 365 days the phone syncs, with
  the server's `historyStart` (now decoded by `ServerOnboardingRow`, with `oldestChecked`). The server's cursor does
  not move the start: days it checked beyond the year are on the server, not the phone (Codex review on #491). `storedHistory.earliestDay` is not used: days the
  server holds older than the year still have to reach the phone, and the fill returns them without asking Tesla.
- The walk runs in the foreground only. Tesla's 529 is kept on the walk's own progress (`nextAttemptAt`), not an
  account throttle, because only the selected site walks.
- Core `SiteHistoryCheckpoints` stays: the Wasm bridge calls it.
- `SolarLayoutDetectionRunner`'s history sync became `SolarHistorySync`; nothing on the phone detects.
- The two old `BGProcessingTask` identifiers stay registered for one release in `RetiredBackgroundTasks`: a launch
  completes at once and pending requests are cancelled at registration. iOS launching an identifier with no handler
  crashes, and an older build's pending request could still fire after the upgrade. PR (d) removes them.
- `SolarLayoutOwedReveals` is gone with the detection that owed reveals; launch maintenance deletes its file, the
  unsynced markers and the old onboarding progress and day ledger.
- `ServerSolarLayoutRecords.addOnChange` keeps no removal: its owners (the progress model, the app model and the
  lifecycle) live as long as the app, and the demo's model listens to its own offline instance.

## Decisions made while building (d)

- No upload path stays. A tester who never opened a phase (b) build loses any setup that was not uploaded (product
  owner, 2026-11-30). Records already in a user's private iCloud are left there: the app no longer has CloudKit to
  delete them. The privacy and account deletion pages explain how to remove those historical records.
- The server body is the only source for readers; with no cached body a site needs a location.
- The cloud session barrier went with the sync. What it also did, retry a failed sign-out cleanup at the next
  authorization, stays as `PWUsageAppModel.solarCleanupPending` and `retrySolarCleanup`.
  Overlapping callers share one `SolarSessionCleanup` run before loading account data.
- Launch maintenance deletes the `SolarLayout` folder (layout records and CKSyncEngine state), the upload ledger
  (`SolarSetupUploads.json`) and the `pwusage.solarLayoutZoneSaved` default on every launch.
- `RetiredBackgroundTasks`, its two identifiers and the `processing` background mode are gone: only the forecast's
  app refresh task remains.
- The iOS client of `solar-layout/import`, `ServerSolarImport`, `SolarSetupUpload` and `SolarLayoutCloudMerge` are
  deleted; the web route stays. Writes encode with a plain `JSONEncoder`, since the location and manual layout
  bodies carry no dates. The shared `server-solar-import.json` fixture went with the iOS decoder.

## Left to the builder

- Exact Swift type names and file split within the budgets.
- Whether the cached body is stored raw or as the decoded struct.

## Needs checking on a phone (handoff)

First launch after the upgrade (location, manual layout and detected layout survive; no reveal replay),
two accounts on one home (same setup; the first viewer uses up the reveal), the reveal moment, and
onboarding progressing with the app closed.
