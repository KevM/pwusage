# Server Solar Setup (b): iOS Reads, Writes and Upload — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** iOS reads and writes each site's location and manual layout through the server, shows the server's detection result and onboarding progress, and uploads what a phone already has once, so setup is shared across apps and accounts.

**Architecture:** Pure wire types, row-to-record mapping and the upload body live in PWUsageCore (`SolarLayout/`). The app gets one cache-backed actor, `ServerSolarLayoutRecords`, that every existing reader moves to (same `record(scope:)` shape as `SolarLayoutRecordStore`), plus an `@Observable` `SolarSetupProgressModel` that builds the existing `SiteHistoryStatus` view model from the server body and owns refresh, nudge and reveal ack. On-device detection, onboarding runs and iCloud uploads stop being *called* here; PR (c) deletes the code.

**Tech Stack:** Swift 6 / SwiftUI, Swift Testing, PWUsageCore SPM package, CloudKit `CKSyncEngine`; Next.js route + Vitest for the two server tasks.

**Spec:** `docs/superpowers/specs/2026-11-28-server-solar-setup-design.md` (read it first; section numbers below refer to it).

**Worktree:** `/Users/kevm/github/pwusage-server-solar-setup`, branch `feat/ios-server-solar-setup` (off `origin/main` after PR #478 merged). `cmd/next-app/.env` and `cmd/next-app/wasm/pwusage-core.wasm` are already present. Never read, print or copy `.env`.

## Global Constraints

- iOS is in beta: change mobile APIs in place, no version gates or old-build compatibility.
- Pure logic and contracts go in PWUsageCore; transport and observable state stay in the app (`cmd/ios-app/ARCHITECTURE.md#where-code-goes`).
- TDD: every task writes its failing test first.
- iOS: `./cmd/ios-app/lint.sh` clean (SwiftFormat + `swiftlint --strict`, zero violations, no `swiftlint:disable`, no baseline), zero compiler warnings (fix pre-existing ones you see), `./cmd/ios-app/run-core-tests.sh`, `PWUSAGE_TEST_TIMEOUT_SECONDS=240 ./cmd/ios-app/run-tests.sh --quick` while iterating and the default `run-tests.sh` (timeout 600) before the last commit.
- Web (tasks 1–2): `npm run lint`, `npm run typecheck`, `npm test -- --run`, `npm run build` in `cmd/next-app`.
- SwiftLint budgets: line 120, file 400, type body 350, function body 50, complexity 10, ≤5 parameters.
- Demo mode never touches the network; it reads fixtures only.
- User-facing copy follows `docs/voice-and-terms.md`.
- Before editing a folder, read its `README.md` and parents'; keep them true in the same commit. New core files are listed in `Packages/PWUsageCore/Sources/PWUsageCore/SolarLayout/README.md`.
- Conventional commits ending with `Co-Authored-By: <the model that wrote it> <noreply@anthropic.com>`. Use `git -C <worktree>`, never `cd … && git`.
- Server JSON dates are ISO 8601 with fractional seconds: always decode with `MobileContractDecoder.make()`.
- Watch refresh every 30 s; nudge at most once a minute; otherwise read at most once per 5 minutes; no background tasks (spec §6).
- Reveal is the server's single per-site `revealOwed`, acknowledged with `GET solar-system?ackReveal=1` (spec §5).

## Review Focus

1. **Offline or failing server on first launch after the upgrade.** The readers must still see the phone's setup: until a site's upload is confirmed, `ServerSolarLayoutRecords.record(scope:)` falls back to the local `SolarLayoutRecordStore` record when the server cache is empty. Pinned by Task 7's `fallsBackToLocalRecordUntilUploadConfirmed`.
2. **A 304 or a write after sign-out / account switch.** A response that lands after the scope changed must not write the cache of the new account. Pinned by Task 7's `dropsResponseForStaleScope`.
3. **A manual layout with more than the server allows** (11 systems, an 81-character label from an old phone). Upload drops only that group (`rejected.manualLayout`), and the editor blocks saving it. Pinned by Task 5's `encodesOverLimitManualLayoutUnchanged` (server decides) and Task 11's editor test.
4. **Repeated activations.** The upload runs once per account+site; a transport error retries on the next activation, a 4xx never loops. Pinned by Task 9's ledger tests.
5. **The reveal during a refresh.** A refresh that lands while the house is rising must not replay or cancel the reveal; ack is sent once. Pinned by Task 10's `acknowledgesRevealOnce`.

---

### Task 1: Server — onboarding finish check reads the kept row

The `TODO.md` entry "Server solar setup, before (b) ships". After a detection, `postEval` in `history-onboarding-service.ts` (around line 630) passes `detectOut.forecastLayout?.confidence` and `detectOut.result`. When `saveDetectionResult`/`saveDetectionFailure` kept an existing usable result (no downgrade), the check must judge the kept row.

**Files:**
- Modify: `cmd/next-app/src/lib/history-onboarding-service.ts`
- Test: `cmd/next-app/src/lib/history-onboarding-service.test.ts`
- Modify: `TODO.md` (remove the finished part of the entry; keep the two parked items as their own line)

**Interfaces:**
- Consumes: `isUsableDetectedResult(result)` from `solar-system-presentation.ts`; `layout` (the row returned by the save).
- Produces: nothing new.

- [ ] **Step 1: Write the failing test** `keeps improving when a usable medium layout survives a failed detection`: row has a usable medium result at the ready coordinates; `detectLayout` returns status `failed` (or `lowConfidence`); `saveDetectionFailure` returns the row unchanged (still medium). Assert the saved onboarding `status` is `'active'` and `finishReason` is `null` (not `'detector_needs_other_action'`). Add the mirror `finishes layout_found when the kept row is high`: kept row high, detection returns medium → `finishReason === 'layout_found'`.
- [ ] **Step 2:** `npx vitest run src/lib/history-onboarding-service.test.ts` → the new tests FAIL.
- [ ] **Step 3:** In the `postEval` call, compute `kept = isUsableDetectedResult(layout?.result ?? null) ? layout.result : null`; pass `layoutConfidence: kept ? kept.confidence : <current detectOut expression>` and `lastDetectionResult: kept ?? detectOut.result`.
- [ ] **Step 4:** Run the file again → PASS; then `npm test -- --run` → all pass.
- [ ] **Step 5:** Commit `fix(web): judge onboarding by the layout it kept`.

### Task 2: Server — presentation fields iOS needs, copy, and a shared fixture

iOS keeps its own wording (spec §2) but cannot see the account's Tesla retry time, so add it. The "Starts while pwusage is open" line is now false (the server runs onboarding); change it to `Starts soon` on both sides. Commit a JSON fixture that iOS core decodes, and a server test that fails when the body drifts from it.

**Files:**
- Modify: `cmd/next-app/src/lib/solar-system-presentation.ts` (+ its test)
- Create: `cmd/next-app/src/lib/solar-system-fixture.test.ts`
- Create: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/server-solar-system.json`
- Create: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/server-solar-import.json`

**Interfaces:**
- Produces: `SolarSystemPresentation.teslaRetryAfter: string | null` (ISO, the `userRetryAfter` passed in, or null). Fixture files read by Task 3.

- [ ] **Step 1: Failing tests.** In the presentation test: `teslaRetryAfter` equals `userRetryAfter.toISOString()` when given, `null` otherwise; `loading` with no onboarding row and no counts has `statusLine === 'Starts soon'`. In `solar-system-fixture.test.ts`: build a body with `composeSolarSystemBody` from fixed rows (Harrison-like: exact `device` location `37.77, -122.42`, a usable `medium` 2-plane detected result with `detectorVersion: 2`, a manual layout with one system `{id, label: 'Main', installMonth: 7, installYear: 2023, inverterAcKw: 7.6, faces: [{id, panelCount: 10, panelWatts: 400, azimuthDegrees: 180, tiltDegrees: 20}, {panelCount: 6, panelWatts: 400}]}` (second face without id), an `active` onboarding row with `nextAttemptAt`, ledger days, `revealOwed: true`) and a fixed `now`; `JSON.parse(JSON.stringify(body))` must deep-equal the fixture file. Second case: the import response (same body plus `applied: {location: true, manualLayout: false, result: true}` and `rejected: {manualLayout: 'Include at most 10 systems.'}`). When `UPDATE_SOLAR_FIXTURES=1`, the test writes the files instead of comparing.
- [ ] **Step 2:** Run both test files → FAIL.
- [ ] **Step 3:** Add `teslaRetryAfter` to the interface and builder; change the copy; generate fixtures with `UPDATE_SOLAR_FIXTURES=1 npx vitest run src/lib/solar-system-fixture.test.ts`.
- [ ] **Step 4:** Run without the variable → PASS; full web checks pass.
- [ ] **Step 5:** Commit `feat(web): expose the Tesla retry time to iOS and share a solar fixture`.

### Task 3: Core — server wire types

**Files:**
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SolarLayout/ServerSolarSystem.swift`
- Test: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/SolarLayout/ServerSolarSystemTests.swift` (follow the existing folder layout under `Tests/PWUsageCoreTests`; check how other tests load `Fixtures/` resources and copy that)
- Modify: `SolarLayout/README.md`

**Interfaces:**
- Produces (all `public`, `Decodable, Equatable, Sendable`):
  - `ServerSolarSystem { onboarding: ServerOnboardingRow?; solarLayout: ServerSolarLayoutRow?; storedHistory: ServerStoredHistory?; presentation: ServerSolarPresentation }`
  - `ServerSolarImport { system: ServerSolarSystem; applied: Applied; rejected: Rejected }` decoding the flat import JSON (system fields at top level); `Applied { location, manualLayout, result: Bool }`, `Rejected { location, manualLayout, result: String? }`.
  - `ServerSolarLayoutRow { latitude, longitude: Double?; locationSource: SolarLocationSource?; locationSetAt: Date?; result: DetectedSolarLayout?; detectedAt, attemptedAt: Date?; detectorVersion: Int?; resultLatitude, resultLongitude: Double?; resultLocationSource: SolarLocationSource?; manualLayout: ServerManualLayout?; manualSetAt: Date?; revealOwed: Bool }`
  - `ServerManualLayout { systems: [System] }`, `System { id: String?; label: String?; installMonth, installYear: Int?; inverterAcKw: Double?; faces: [Face] }`, `Face { id: String?; label: String?; panelCount: Int; panelWatts: Double; azimuthDegrees, tiltDegrees: Double? }` — also `Encodable` (Task 5 and writes send it).
  - `ServerOnboardingRow { status: Status; pauseReason: PauseReason?; finishReason: FinishReason?; nextAttemptAt: Date?; waitReason: String? }` with `Status { active, running, paused, finished }`, `PauseReason { reconnectTesla = "reconnect_tesla", signIn = "sign_in" }`, `FinishReason` with every server raw value (`layout_found`, `layout_already_usable`, `reached_history_start`, `reached_one_year`, `no_solar_production`, `location_needed`, `detector_needs_other_action`, `history_unavailable`) plus `unknown` for anything else (custom `init(from:)`).
  - `ServerStoredHistory { storedDays: Int; earliestDay, latestDay: String? }`
  - `ServerSolarPresentation { phase: Phase; downloadedDays, producingDays, clearDays: Int; days: [Day]; isOnboardingActive, revealOwed, hasManualLayout: Bool; wedgeAzimuthRange90: [Double]?; teslaRetryAfter: Date? }`, `Phase { loading, waiting, needsLocation, needsReconnect, foundImproving, foundFinal, unavailable }`, `Day { day: String; type: SolarDayType? }`. Unknown keys are ignored.

- [ ] **Step 1: Failing tests:** `decodesServerFixture` (decode `server-solar-system.json` with `MobileContractDecoder.make()`; assert location `37.77/-122.42/.device`, result status `.detected` with 2 planes, `detectorVersion == SolarLayoutDetector.version`, manual system label `Main`, second face `id == nil`, onboarding `.active`, `revealOwed`, presentation phase and counts); `decodesImportFixture` (applied flags and `rejected.manualLayout`); `unknownFinishReasonDecodes` (`"finishReason":"something_new"` → `.unknown`).
- [ ] **Step 2:** `./cmd/ios-app/run-core-tests.sh --debug --filter ServerSolarSystemTests` → FAIL (types missing).
- [ ] **Step 3:** Implement the types.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(ios): decode the server's solar system body in core`.

### Task 4: Core — map the server row to `SolarLayoutRecord`, and manual layouts both ways

**Files:**
- Create: `…/SolarLayout/ServerSolarLayoutMapping.swift`
- Test: `…/SolarLayout/ServerSolarLayoutMappingTests.swift`

**Interfaces:**
- Consumes: Task 3 types; `SolarLayoutRecord`, `ManualSolarLayout` (`SolarHealth/ManualSolarLayout.swift`).
- Produces:
  - `extension SolarLayoutRecord { public init(server row: ServerSolarLayoutRow, siteID: String, calendar: Calendar) }`
  - `extension ManualSolarLayout { public init(server: ServerManualLayout, siteID: String, calendar: Calendar) }`
  - `extension ServerManualLayout { public init(_ manual: ManualSolarLayout, calendar: Calendar) }`
  - `extension ManualSolarLayout { public var serverLimitIssue: String? }` — nil when it fits; otherwise a short user-facing reason. Limits mirror `validateManualSolarLayout` in `cmd/next-app/src/lib/solar-layout-repo.ts` (read it for the exact bounds): 1–10 systems, 1–20 faces per system, labels ≤80 characters after trimming, install year 1990–2100, inverter `0 < kW ≤ 500`, panel count integer `1…10_000`, panel watts `0 < W ≤ 5_000`, azimuth 0–360, tilt 0–90.

Rules:
- Location: `SolarHomeLocation(latitude:longitude:source:)` only when all three are non-nil; same for `resultLocation`. Adopt the server's numbers as-is; never re-round.
- `installDate` ↔ `installMonth`/`installYear`: `calendar.date(from: DateComponents(year:month:day: 1))` and back with `calendar.dateComponents([.year, .month], …)`. Use the device calendar (`Calendar.current`) at call sites: iOS has no site time zone, and the editor already normalizes with the device calendar. Month without year (or the reverse) → nil date.
- A server `id` that parses as a UUID is kept. A missing or unparsable id gets a deterministic UUID: SHA-256 of `"\(siteID)|s\(systemIndex)"` (system) or `"\(siteID)|s\(systemIndex)|f\(faceIndex)"` plus the face/system's JSON-encoded content (sorted keys, without `id`), first 16 bytes, with RFC 4122 version 5 and variant bits set. Outgoing ids are lowercased `uuidString`.

- [ ] **Step 1: Failing tests:** `mapsFixtureRowToRecord` (from the Task 2 fixture: location, result, `detectorVersion`, `resultLocation`, manual layout, `manualSetAt`; `record.response(historyEnabled: true)` returns an enabled layout); `missingLocationGivesNilLocation`; `keepsServerIds`; `derivesStableIdForMissingId` (decode twice → same UUID; different site → different UUID; changing the face's `panelCount` changes it); `installMonthRoundTrips` (July 2023 → date → July 2023 with a `America/Los_Angeles` calendar and with `Pacific/Auckland`); `serverLimitIssue` table test: 10 systems ok / 11 → message, 20 faces ok / 21, 80-char label ok / 81, panelCount 0, inverter 501, tilt 91.
- [ ] **Step 2:** `run-core-tests.sh --debug --filter ServerSolarLayoutMappingTests` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(ios): map server solar rows and manual layouts in core`.

### Task 5: Core — the one-time upload body

**Files:**
- Create: `…/SolarLayout/SolarSetupUpload.swift`
- Test: `…/SolarLayout/SolarSetupUploadTests.swift`

**Interfaces:**
- Produces: `public struct SolarSetupUpload: Encodable, Equatable, Sendable { location: Location?; manualLayout: ServerManualLayout?; result: Result? ; var isEmpty: Bool }` with `Location { latitude, longitude: Double; source: SolarLocationSource }`, `Result { result: DetectedSolarLayout; detectedAt: Date; detectorVersion: Int; resultLatitude, resultLongitude: Double; resultLocationSource: SolarLocationSource }`, and `public init(record: SolarLayoutRecord?, calendar: Calendar)`. Field names match `SolarSetupUpload` in `cmd/next-app/src/lib/solar-layout-repo.ts`. Encode with `JSONEncoder` using `.iso8601` dates with fractional seconds (a formatter like `fetchSolarHistory`'s) and omit nil keys.

Rules (spec §3–4): no `estimated` location; `manualLayout` only when non-nil and has at least one system (a local clear is not uploaded); `result` only when `result`, `detectedAt`, `detectorVersion` and `resultLocation` are all present. Everything else is the server's call: do not filter by limits, version or usability on the phone.

- [ ] **Step 1: Failing tests:** `nilRecordIsEmpty`; `skipsEstimatedLocation`; `encodesServerFieldNames` (encode a full record, decode as `[String: Any]` via `JSONSerialization`, assert keys `location.latitude`, `manualLayout.systems[0].installMonth`, `result.resultLatitude`, `result.detectedAt` is a string with fractional seconds); `skipsResultWithoutResultLocation`; `encodesOverLimitManualLayoutUnchanged` (11 systems → still 11 in the body).
- [ ] **Step 2–4:** filter `SolarSetupUploadTests`: FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(ios): build the one-time solar setup upload in core`.

### Task 6: App — solar setup API

**Files:**
- Create: `cmd/ios-app/PWUsage/Networking/PWUsageAPI+SolarSetup.swift`
- Test: `cmd/ios-app/PWUsageTests/PWUsageAPITests+SolarSetup.swift` (copy the URLProtocol stub pattern from `PWUsageAPITests+SolarHistoryFill.swift`)

**Interfaces:**
- Produces:
  ```swift
  enum SolarSystemFetch: Equatable, Sendable { case notModified; case body(ServerSolarSystem, data: Data, etag: String?) }
  enum SolarSetupNudge: Equatable, Sendable { case accepted; case rateLimited(retryAfter: TimeInterval) }
  protocol SolarSetupAPI: Sendable {
      func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch
      func saveLocation(_ location: SolarHomeLocation, siteID: String) async throws -> SolarSystemFetch   // PUT solar-layout/location {latitude, longitude, source}
      func clearLocation(siteID: String) async throws -> SolarSystemFetch                                   // DELETE solar-layout/location
      func saveManualLayout(_ layout: ServerManualLayout, siteID: String) async throws -> SolarSystemFetch // PUT solar-layout/manual (body = the layout)
      func clearManualLayout(siteID: String) async throws -> SolarSystemFetch                              // DELETE solar-layout/manual
      func importSolarSetup(_ upload: SolarSetupUpload, siteID: String) async throws -> (ServerSolarImport, data: Data, etag: String?) // POST solar-layout/import
      func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge                                 // POST onboarding/step
      func restartOnboarding(siteID: String) async throws -> SolarSystemFetch                              // POST onboarding/restart
  }
  extension PWUsageAPI: SolarSetupAPI
  ```
  All URLs via `makeSiteURL(siteID:suffix:)`; JSON bodies set `Content-Type: application/json`; `If-None-Match` only on the GET; `ackReveal=1` query when acknowledging. Writes return `.body` (never `.notModified`); `data` is the raw response bytes for the cache. A 529 from `step` → `.rateLimited(retryAfter:)` from `Retry-After` (default 60). Other statuses go through `check(_:data:)`; a decode failure is `PWUsageAPIError.invalidResponse`. Add `SolarSetupAPI` to `PWUsageApplicationAPI` if that composite exists (check `PWUsageAPI+Conformances.swift`) and give any test fakes of it stub methods.

- [ ] **Step 1: Failing tests:** `fetchSendsIfNoneMatchAndHandles304`; `fetchAcknowledgesRevealWithQuery` (URL ends `solar-system?ackReveal=1`); `fetchReturnsBodyAndEtag` (serve the core fixture JSON — reference it from the core package's `Fixtures` folder the same way other app tests load core fixtures, or copy it into `PWUsageTests/Fixtures`); `saveLocationPutsJSON` (method, path `/api/site/<id>/solar-layout/location`, body keys, no `Origin` header); `saveManualLayoutPutsLayout`; `clearManualLayoutDeletes`; `importPostsUpload` (decodes applied/rejected); `nudgeRateLimitedReadsRetryAfter` (529 + `Retry-After: 120` → `.rateLimited(120)`); `unauthorizedThrowsSignInRequired`.
- [ ] **Step 2:** `PWUSAGE_TEST_TIMEOUT_SECONDS=240 ./cmd/ios-app/run-tests.sh --quick PWUsageTests/PWUsageAPISolarSetupTests` (use the suite's actual name) → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS; `lint.sh` clean.
- [ ] **Step 5:** Commit `feat(ios): call the server's solar setup routes`.

### Task 7: App — `ServerSolarSystemCache` and `ServerSolarLayoutRecords`

**Files:**
- Create: `cmd/ios-app/PWUsage/State/Solar/ServerSolarSystemCache.swift`
- Create: `cmd/ios-app/PWUsage/State/Solar/ServerSolarLayoutRecords.swift`
- Create: `cmd/ios-app/PWUsage/State/Solar/SolarLayoutRecordSource.swift`
- Test: `cmd/ios-app/PWUsageTests/ServerSolarLayoutRecordsTests.swift`
- Modify: `cmd/ios-app/PWUsage/State/Solar/README.md` if present (else the nearest parent README)

**Interfaces:**
- Consumes: Task 3–4 types; `SolarSetupAPI` (Task 6); `SolarLayoutRecordStore` (read-only fallback).
- Produces:
  ```swift
  /// Readers' view of a site's layout record. Both the server adapter and test fakes conform.
  protocol SolarLayoutRecordSource: Sendable {
      func record(scope: SolarForecastSiteScope) async throws -> SolarLayoutRecord?
      func response(scope: SolarForecastSiteScope, historyEnabled: Bool) async throws -> MobileSolarLayoutResponse
  }
  actor ServerSolarSystemCache {   // file per account+site: Application Support/ServerSolarSystem/<sha256(account|site)>.json, excluded from backup, completeUntilFirstUserAuthentication (copy SolarLayoutRecordStore.save)
      struct Entry: Codable, Equatable, Sendable { let body: Data; let etag: String?; let fetchedAt: Date }
      func entry(scope:) -> Entry?;  func store(_ entry: Entry, scope:) throws;  func removeAll() throws
  }
  actor ServerSolarLayoutRecords: SolarLayoutRecordSource {
      static let shared: ServerSolarLayoutRecords
      init(api: (any SolarSetupAPI)?, cache: ServerSolarSystemCache, legacy: SolarLayoutRecordStore?,
           isUploadConfirmed: @escaping @Sendable (SolarForecastSiteScope) async -> Bool, calendar: Calendar = .current, now: @escaping @Sendable () -> Date = Date.init)
      func system(scope:) -> ServerSolarSystem?                         // decoded cache body
      @discardableResult func refresh(scope:, acknowledgingReveal: Bool = false, maxAge: TimeInterval = 0) async throws -> ServerSolarSystem?
      func setLocation(_ location: SolarHomeLocation, scope:) async throws
      func setManualLayout(_ layout: ManualSolarLayout?, scope:) async throws   // nil → DELETE
      func restartOnboarding(scope:) async throws
      func adopt(_ data: Data, etag: String?, scope:) throws              // after import (Task 9) or demo seeding
      func removeAll() async throws
      var onChange: (@Sendable (SolarForecastSiteScope) -> Void)?  (set via a setter method)
  }
  ```
  `record(scope:)`: the cached body's row mapped with `SolarLayoutRecord(server:siteID:calendar:)`; when there is no cached row **and** `isUploadConfirmed(scope)` is false, return `legacy?.record(scope:)` (Review Focus 1). `response` is `record?.response(historyEnabled:)` with the old store's needs-location default. `refresh` skips the request when the entry is younger than `maxAge`; a `.notModified` updates `fetchedAt` only. Every write or refresh stores the response bytes and ETag, then calls `onChange`. A response is dropped when the scope's account is no longer the active one (take an `activeAccountScopeID` provider like `SolarLayoutRecordStore` does) — Review Focus 2. No network in `record(scope:)`.

- [ ] **Step 1: Failing tests** (fake `SolarSetupAPI` and temp directories): `recordComesFromCachedBody`; `fallsBackToLocalRecordUntilUploadConfirmed` (server cache empty, legacy has a record, unconfirmed → legacy record; confirmed → nil); `refreshStoresBodyAndEtag`; `refreshSendsCachedEtagAnd304KeepsBody`; `refreshHonorsMaxAge`; `setLocationAdoptsServerCoordinates` (server returns rounded `37.77`; record shows `37.77`, not the phone's `37.7749`); `clearManualLayoutSendsDelete`; `dropsResponseForStaleScope`; `onChangeFiresAfterWrite`; `cacheSurvivesNewInstance`.
- [ ] **Step 2:** run the suite with `run-tests.sh --quick` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS; lint clean.
- [ ] **Step 5:** Commit `feat(ios): cache the server's solar system per site`.

### Task 8: App — move every reader and writer to the server adapter; stop on-device detection calls

**Files (modify):**
- `PWUsage/State/Home/DashboardCoordinator.swift` (`records: SolarLayoutRecordStore` → `records: any SolarLayoutRecordSource`, plus a `solarSetup: ServerSolarLayoutRecords?` for writes; default `.shared`)
- `PWUsage/State/Home/DashboardCoordinator+HomeLocation.swift` — `saveHomeLocation` calls `solarSetup.setLocation`; drop the `runner?.runIfDue` task; keep invalidation, timing reload and country sync. Update the doc comments ("saves it to the server").
- `PWUsage/State/Home/DashboardCoordinator+ManualLayout.swift` — `saveManualLayout` calls `solarSetup.setManualLayout(layout?.normalized())`.
- `PWUsage/State/Home/DashboardCoordinator+SolarLayout.swift` — no `scheduleLayoutDetection`; before reading the record, `try? await solarSetup?.refresh(scope:, maxAge: layoutInvalidated ? 0 : 300)`. History sync (`runner.syncHistory`) stays: forecast and Solar Health still need it.
- `PWUsage/State/Home/DashboardCoordinator+RateCountry.swift`, `PWUsage/State/Solar/SolarHealthModel.swift`, `PWUsage/App/PWUsageAppModel+BackgroundForecast.swift` — read through `SolarLayoutRecordSource`.
- `PWUsage/App/PWUsageAppModel.swift`, `PWUsageAppModel+Sites.swift` (`DefaultCoordinatorDependencies.solarRecords` type), `PWUsage/App/PWUsageApp.swift` — wire `ServerSolarLayoutRecords.shared` with the live API; stop calling `BackgroundSolarLayoutDetection.scheduleSelectedRecordIfDue()` and the cloud handler's `runIfDue` (line ~386). Leave `register()` calls (PR (c) removes them with the identifiers).
- `PWUsage/Authentication/SolarSessionCleanup.swift` — also `removeAll()` on the server cache.
- `PWUsage/Demo/DemoSession.swift`, `PWUsage/Demo/DemoSolarHealth.swift`, `PWUsage/Views/Solar/SolarForecastPreviews.swift` — `ServerSolarLayoutRecords(api: nil, …)` seeded with `adopt(_:etag:scope:)` from a bundled fixture.
- Create: `PWUsage/Resources/demo-solar-system.json` — a `solar-system` body equivalent to today's seeded demo record (San Francisco `37.77, -122.42`, `device`; the two 4 kW east/west planes, `high`; `DemoSolarHealth.manualLayout` with month/year `7/2023`; onboarding `finished`/`layout_found`; `revealOwed: false`).
- Tests: update `DashboardCoordinatorTests` fakes, `DemoSessionTests`, `PWUsageAppModelTestSupport` and any test constructing these types.

**Interfaces:**
- Consumes: Task 7.
- Produces: `DashboardCoordinator.init(… records: any SolarLayoutRecordSource = ServerSolarLayoutRecords.shared, solarSetup: ServerSolarLayoutRecords? = .shared …)`.

- [ ] **Step 1: Failing tests:** `saveHomeLocationWritesToServer` (fake API sees PUT; no `runIfDue` on the fake runner); `saveManualLayoutWritesToServer`; `layoutLookupRefreshesWithinFiveMinutes` (second lookup inside 300 s sends no request; after `invalidateSolarLayout()` it does); `demoReadsFixtureWithoutNetwork` (demo session's records return the fixture record; the API fake is never called); `signOutClearsServerCache`.
- [ ] **Step 2:** run the touched suites with `--quick` → FAIL.
- [ ] **Step 3:** Implement. Keep each file within budgets.
- [ ] **Step 4:** Full `run-tests.sh --quick` → PASS; lint clean; zero warnings.
- [ ] **Step 5:** Commit `feat(ios): read and write solar setup through the server`.

### Task 9: App — one-time upload with a ledger; iCloud becomes a one-time read

**Files:**
- Create: `PWUsage/State/Solar/SolarSetupUploadLedger.swift` — actor; file `Application Support/SolarSetupUploads.json` (excluded from backup) mapping `"\(account)|\(site)"` → `uploadedAt: Date`.
- Create: `PWUsage/State/Solar/SolarSetupMigration.swift` — `@MainActor final class` (or actor) with `func run(accountScopeID: String, siteIDs: [String]) async`.
- Modify: `PWUsage/State/Solar/SolarLayoutCloudSync.swift`, `SolarCloudTransport.swift` — no uploads: `recordChanged` is a no-op, nothing calls `sendChanges`, and the engine is created with `CKSyncEngine.Configuration.automaticallySync = false`. Activation runs one `fetchChanges()` and exposes `func awaitInitialFetch() async` (returns at once if there is no transport or the fetch already finished/failed).
- Modify: `PWUsage/App/PWUsageAppModel+Sites.swift` / `PWUsageAppModel.swift` — after an authorized site list installs (where `activateSolarCloudSession` runs), start `migration.run(accountScopeID:siteIDs: sites.map(\.id))` for **every** site. ServerSolarLayoutRecords' `isUploadConfirmed` reads this ledger.
- Tests: `PWUsageTests/SolarSetupMigrationTests.swift`, `SolarSetupUploadLedgerTests.swift`; update cloud-sync tests that asserted uploads.

**Behavior (spec §4):** per site, skip if the ledger has it. Otherwise read `SolarLayoutRecordStore.record(scope:)`; if nil and the cloud sync has a transport, `await awaitInitialFetch()` and read again. Build `SolarSetupUpload(record:calendar:)` and POST it (an empty upload is still sent: it starts server onboarding). On 200: `ServerSolarLayoutRecords.adopt` the response, log each `rejected` group with `Logger(subsystem: "fm.rodeo.pwusage", category: "solar-layout")` (no coordinates in logs), mark the ledger. On `requestRejected` (4xx other than 401): log and mark done. On `signInRequired`, transport errors and `recoverableServerError`: leave unmarked; the next activation retries. Sites run one at a time; a cancelled run (sign-out) stops between sites. Never upload for demo.

- [ ] **Step 1: Failing tests:** `uploadsEachSiteOnce` (two sites, second run sends nothing); `emptyRecordSendsEmptyBody`; `readsICloudOnceWhenNoLocalRecord` (fake sync: record appears after `awaitInitialFetch`); `transportErrorRetriesNextActivation`; `clientErrorMarksDone`; `adoptsServerResponse` (record after upload equals the server's, not the phone's); `cloudSyncNoLongerUploads` (a local write does not call the engine's `addPendingSaves`/`sendChanges`).
- [ ] **Step 2–4:** FAIL → implement → PASS (`--quick`), lint clean.
- [ ] **Step 5:** Commit `feat(ios): upload each phone's solar setup to the server once`.

### Task 10: App — server-driven progress, nudge and reveal

**Files:**
- Modify: `PWUsage/State/Solar/SiteHistoryStatus.swift` — replace `progress: SiteHistoryOnboardingProgress?` and `throttledUntil` with:
  ```swift
  struct Onboarding: Equatable, Sendable {
      enum Phase: Equatable, Sendable { case active, paused(ServerOnboardingRow.PauseReason), finished(ServerOnboardingRow.FinishReason) }
      let phase: Phase; let nextAttemptAt: Date?
  }
  let onboarding: Onboarding?;  let throttledUntil: Date?   // = presentation.teslaRetryAfter
  init(scope: SolarForecastSiteScope, server: ServerSolarSystem, siteID: String, calendar: Calendar)
  ```
  `running` maps to `.active`. Days, counts and wedge come from `presentation` (`days`, `downloadedDays`, `producingDays`, `clearDays`, `wedgeAzimuthRange90`); result and location from the row; `isRevealOwed = presentation.revealOwed && layout != nil`. Keep the old init only if PR (c)'s code still compiles against it; otherwise move its callers (`SiteHistoryOnboardingLifecycle.refreshStatus`) to build a status without progress — they stop being reachable in this task.
- Modify: `PWUsage/Views/Settings/SiteHistoryPresentation.swift` and the `SolarSystem*` views that read `status.progress` — switch to `status.onboarding`; `"Starts while pwusage is open"` → `"Starts soon"`. Wording otherwise unchanged.
- Create: `PWUsage/State/Solar/SolarSetupProgressModel.swift` — `@MainActor @Observable final class`:
  ```swift
  private(set) var status: SiteHistoryStatus?
  init(records: ServerSolarLayoutRecords, api: (any SolarSetupAPI)?, now: @escaping () -> Date = Date.init,
       sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) })
  func activate(scope: SolarForecastSiteScope)          // foreground / site change: refresh(maxAge: 300)
  func setWatching(_ watching: Bool)                     // Solar System screen or banner visible
  func acknowledgeReveal()                               // refresh(acknowledgingReveal: true), once per owed reveal
  func restart()                                         // Debug "Forget onboarding progress" → restartOnboarding
  func stop()                                            // sign-out
  #if DEBUG func replayReveal() #endif                   // local only: sets a local override that makes status.isRevealOwed true once; never calls the server
  ```
  While watching and `presentation.isOnboardingActive`: refresh every 30 s (`If-None-Match` via the cache). While watching, phase `loading` or `waiting`, and `onboarding.nextAttemptAt` is nil or past: nudge at most once per 60 s; `.rateLimited(retryAfter:)` pushes the next nudge to `now + retryAfter`. Not watching: no loop. `status` rebuilds from `records.system(scope:)` after every refresh and on the records' `onChange`. Keep the loop cancellable and replaced on scope change.
- Modify: `PWUsageAppModel+Sites.swift` — `siteHistoryStatus` reads `progressModel.status` (drop the `awaitsSolarCloudRecords` gate only if Task 9 removed that flag; otherwise keep it); `solarSystemRevealSeen()` → `progressModel.acknowledgeReveal()`; `homeLocationSaved()` → `progressModel.activate` (the server reactivates onboarding itself); `updateHistoryOnboarding()` keeps activating the lifecycle for deep history and Solar Health only.
- Modify: `SiteHistoryOnboardingLifecycle.swift` — `activate` no longer starts the onboarding foreground run; `deactivate`/`runInBackground` schedule and run deep history only. Do not delete onboarding types (PR (c)).
- Modify: `SiteHistoryDebug.swift` — Replay Reveal → `progressModel.replayReveal()`; Forget onboarding progress → `progressModel.restart()`.
- Modify: the Solar System screen and banner views — call `setWatching(true/false)` in `onAppear`/`onDisappear` (and on scene phase changes through the app model).
- Tests: `PWUsageTests/SolarSetupProgressModelTests.swift`, `SiteHistoryStatusServerTests.swift`, update `PWUsageAppModelHistoryOnboardingTests` and the `SiteHistoryPresentation` tests.

- [ ] **Step 1: Failing tests:** `statusFromServerFixture` (phase `.active`, counts, days, `isRevealOwed`); `pausedMapsToNeedsReconnect`; `teslaRetryShowsWaiting` (`teslaRetryAfter` in the future → presentation phase `.waiting` with "Tesla is limiting requests."); `refreshesEvery30sWhileWatchingActive` (fake sleep; three ticks → three GETs); `noLoopWhenNotWatching`; `nudgesAtMostOncePerMinute`; `rateLimitedNudgeWaitsRetryAfter`; `noNudgeWhenFound`; `acknowledgesRevealOnce` (two calls while owed → one `ackReveal=1` request; a refresh landing mid-reveal does not clear the local reveal before ack); `replayRevealIsLocal` (no request); `restartCallsServer`.
- [ ] **Step 2–4:** FAIL → implement → PASS (`--quick`), lint clean, zero warnings.
- [ ] **Step 5:** Commit `feat(ios): show the server's onboarding progress and reveal`.

### Task 11: App — copy and editor limits

**Files:**
- Modify: `PWUsage/Views/SolarSystem/HomeLocationSheet.swift` (lines ~7 and ~83) and `PWUsage/Views/SolarSystem/SolarSystemView.swift` (~340): replace "saved on this device and in your iCloud" wording with: `Rounded to about 1 km and saved with your home, so everyone with access to it sees the same location.` (Check `docs/voice-and-terms.md`; adjust phrasing to its rules if they conflict, keeping the three facts: rounded ~1 km, saved with the home, shared with everyone who has access.)
- Modify: `PWUsage/Views/SolarSystem/ManualLayoutEditor.swift` (and `ManualLayoutReview.swift` if it owns Save) — disable Save and show `layout.serverLimitIssue` under the form when non-nil; cap the add-system/add-face buttons at 10/20.
- Tests: extend `ManualSolarLayoutEditingTests` with `saveDisabledOverServerLimits` (whatever seam the editor's save rule already exposes; add a small pure `canSave` if none).

- [ ] **Step 1:** failing test → **Step 2:** FAIL → **Step 3:** implement → **Step 4:** PASS, lint clean → **Step 5:** commit `feat(ios): say the home location is shared and enforce server layout limits`.

### Task 12: Docs, checks and PR

**Files:**
- Modify: `cmd/ios-app/ARCHITECTURE.md` (domain table row for SolarLayout: now also server wire types and mapping), `Packages/PWUsageCore/Sources/PWUsageCore/SolarLayout/README.md`, `PWUsage/State/Solar` README (or parent) — who owns setup now; `docs/superpowers/specs/2026-11-28-server-solar-setup-design.md` — note the rulings in this plan (device calendar for install month, `teslaRetryAfter`, "Starts soon", Application Support for the cache instead of the app group because no extension reads it); `TODO.md` — tick (b), keep (c)/(d).
- [ ] **Step 1:** Run every check: `./cmd/ios-app/lint.sh`; `./cmd/ios-app/run-core-tests.sh`; `PWUSAGE_TEST_TIMEOUT_SECONDS=600 ./cmd/ios-app/run-tests.sh`; in `cmd/next-app`: `npm run lint && npm run typecheck && npm test -- --run && npm run build`. All pass, zero warnings.
- [ ] **Step 2:** Commit `docs: record server-owned solar setup on iOS`.
- [ ] **Step 3:** Push and open a draft PR `feat(ios): shared solar setup through the server (2/4)`; body lists the phone checks: first launch after the upgrade (location, manual layout and detected layout survive; no reveal replay), two accounts on one home (same setup; first viewer uses up the reveal), the reveal moment, onboarding progressing with the app closed; plus `open /Users/kevm/github/pwusage-server-solar-setup/cmd/ios-app/PWUsage.xcodeproj`.
