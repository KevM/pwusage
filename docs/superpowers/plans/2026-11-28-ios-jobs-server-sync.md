# iOS Smart Shift Jobs on the Server — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** iOS reads and writes Smart Shift Jobs through `/api/site/[id]/jobs`, so Jobs, order and selection match the web and are shared by everyone on a home.

**Architecture:** The web keeps its routes. It only changes template glyph names and pins the no-`Origin` request shape iOS uses. On iOS, `PWUsageCore` gains the wire model (`SiteJob`), the request enum (`SiteJobRequest`), a pure optimistic-sync reducer (`JobsSyncState`), a per-site read cache, and a transport protocol. `LoadProfileStore` stays in core with its public read surface, but persists to the server instead of UserDefaults. The app supplies transports: `PWUsageAPI` for live and `DemoAPI` for in-memory fixtures.

**Tech Stack:** Next.js 15 / TypeScript / Vitest; Swift 6, Swift Testing, SwiftUI, Combine.

**Spec:** `docs/superpowers/specs/2026-11-28-ios-jobs-server-sync-design.md`

## Global Constraints

- Worktree: `/Users/kevm/github/pwusage-ios-jobs-sync`, branch `feat/ios-jobs-server-sync` (web, Tasks 1). The iOS work goes on `feat/ios-jobs-server-sync-ios`, branched from it (Tasks 2–7).
- No migration of phone Jobs. The legacy key `pwusage.loadProfiles.v1` is deleted, never uploaded.
- No new web route, no schema change, no `/api/mobile/...` copy. Selection stays per site; web behavior is unchanged.
- No polling and no fetch per render. Fetch only on Smart Shift appear when the cache is older than **60 s** or missing, and on pull-to-refresh.
- Job name cap: **120** characters (matches `MAXIMUM_JOB_NAME_LENGTH`). Car capacity cap: **200 kWh**.
- Cache key: `pwusage.jobsCache.v1.<siteID>`.
- Copy follows `docs/voice-and-terms.md`. Exact strings:
  - offline note: `Showing saved Jobs. Changes need a connection.`
  - no-cache failure: `Can't load your Jobs`, button `Retry`
  - generic write failure: `Couldn't save. Check your connection and try again.`
- TDD: write the failing test first. Web gates: `npm run lint`, `npm run typecheck`, `npm test -- --run`, `npm run build` (in `cmd/next-app`). iOS gates: `./cmd/ios-app/lint.sh` clean, zero compiler warnings (fix old ones you see), `./cmd/ios-app/run-core-tests.sh`, `./cmd/ios-app/run-tests.sh` (use `--quick` while iterating; prefix `PWUSAGE_TEST_TIMEOUT_SECONDS=<≈2× usual>`).
- Demo mode never touches the network.
- Keep READMEs accurate in the same commit as the code they describe.
- Commits are conventional and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Run git without a leading `cd` (use `git -C <worktree>`).

## Review Focus

1. **A late reply after rapid quick-edit taps.** Tap +5% three times fast; the first reply lands while two taps are queued. The screen must keep showing the latest value, never jump back. Test: `lateReplyDoesNotOverwriteNewerTaps` (Task 3).
2. **The selected Job is deleted on another device, then a tap selects it here.** Expect a 404, a refetch, and a fallback to the server's selection with no crash. Test: `notFoundTriggersRefetch` (Task 4).
3. **Switching homes while a save is in flight.** The reply for home A must never appear in home B's list or cache. Test: `eachSiteHasItsOwnStoreAndCache` (Task 4), plus `.id(site.id)` in Task 6.
4. **A fetch that finishes while edits are pending.** It must not overwrite the optimistic state. Test: `fetchIgnoredWhilePending` (Task 3).
5. **The server returns an empty list (every Job deleted on the web).** iOS shows the existing empty-Jobs state, not the "Can't load" error, and doesn't re-seed. Test: `emptyServerListIsLoadedNotFailed` (Task 4).

---

### Task 1: Web — SF Symbol template glyphs and the no-Origin request shape

**Files:**
- Modify: `cmd/next-app/src/lib/smart-shift-jobs.ts` (`JOB_TEMPLATES` `symbol` and `draft.symbol` values)
- Test: `cmd/next-app/src/lib/smart-shift-jobs.test.ts`
- Create: `cmd/next-app/src/lib/request-security.test.ts`

**Interfaces:**
- Produces: template symbols `ev → car.fill`, `dishwasher → dishwasher.fill`, `washer → washer.fill`, `dryer → dryer.fill`, `washer-dryer-combo → washer.fill`, `custom → slider.horizontal.3` (identical to iOS `JobTemplates.all`).

- [ ] **Step 1: Write the failing test** in `smart-shift-jobs.test.ts`:

```ts
it('uses the same SF Symbol glyph names as the iOS templates', () => {
    expect(JOB_TEMPLATES.map(t => [t.id, t.symbol, t.draft.symbol])).toEqual([
        ['ev', 'car.fill', 'car.fill'],
        ['dishwasher', 'dishwasher.fill', 'dishwasher.fill'],
        ['washer', 'washer.fill', 'washer.fill'],
        ['dryer', 'dryer.fill', 'dryer.fill'],
        ['washer-dryer-combo', 'washer.fill', 'washer.fill'],
        ['custom', 'slider.horizontal.3', 'slider.horizontal.3'],
    ]);
});
```

- [ ] **Step 2:** Run `npm test -- --run src/lib/smart-shift-jobs.test.ts` in `cmd/next-app`. Expected: FAIL (`'car'` ≠ `'car.fill'`).
- [ ] **Step 3:** Change the six templates' `symbol` and `draft.symbol` values. Fix any test elsewhere that asserted the old tokens (`grep -rn "'slider'\|symbol: 'car'" src`).
- [ ] **Step 4: Write `request-security.test.ts`**. It pins behavior that already works (iOS depends on it), so it passes on first run. Build `NextRequest`s against `https://pwusage.test/api/site/s1/jobs`:
  - no `Origin`, no `Sec-Fetch-Site` → `isCrossOriginRequest` is `false` (`it('allows native app requests that send no Origin')`)
  - `Origin: https://pwusage.test` → `false`
  - `Origin: https://evil.test` → `true`
  - `Origin: not a url` → `true`
  - no `Origin`, `Sec-Fetch-Site: cross-site` → `true`
- [ ] **Step 5:** Run `npm run lint && npm run typecheck && npm test -- --run && npm run build`. Expected: all pass.
- [ ] **Step 6: Commit** `feat(web): use SF Symbol glyph names in Job templates`. This includes the spec and plan docs if they aren't committed yet.
- [ ] **Step 7:** Push and open a **draft** PR `feat(web): share Job glyph names with iOS`. In the body, say the iOS PR stacks on it.

---

### Task 2: Core — `SiteJob` wire model, `SiteJobRequest`, name cap

**Files:**
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/LoadTiming/SiteJob.swift`
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/LoadTiming/SiteJobRequest.swift`
- Modify: `LoadTiming/LoadProfile.swift` (`maximumNameLength`, `NewProfile: Equatable, Sendable`, `ProfileEdit: Equatable, Sendable`)
- Modify: `LoadTiming/ProfileDraft.swift` (`isValid` enforces the cap)
- Test: `Tests/PWUsageCoreTests/LoadTiming/SiteJobTests.swift`, `SiteJobRequestTests.swift`, `ProfileDraftTests.swift`

**Interfaces:**
- Produces:

```swift
extension LoadProfile { public static let maximumNameLength = 120 }

public struct SiteJob: Codable, Equatable, Sendable {   // mirrors web SiteLoadProfile
    public var id: String; public var name: String; public var kind: LoadProfileKind
    public var energyKwh: Double; public var durationHours: Double
    public var carSettings: CarLoadSettings?; public var size: JobSize?
    public var actionVerb: String?; public var symbol: String?
    public var sortOrder: Int; public var isSelected: Bool; public var isLastEv: Bool
    public var profile: LoadProfile { get }
}

/// Jobs in server order plus the selection derived from the rows.
public struct SiteJobsSnapshot: Codable, Equatable, Sendable {
    public var profiles: [LoadProfile]
    public var selectedProfileID: String?
    public var lastEVProfileID: String?
    public init(jobs: [SiteJob])   // sorts by sortOrder; selected = row with isSelected, else first; lastEV = row with isLastEv
}

public struct SiteJobsResult: Decodable, Equatable, Sendable {
    public var jobs: [SiteJob]
    public var job: SiteJob?      // present on create and on PATCH /jobs/{id}
}

public enum SiteJobRequest: Equatable, Sendable {
    case create(NewProfile)                                    // POST   jobs
    case duplicate(id: String)                                 // POST   jobs {duplicateFromId}
    case update(id: String, edit: ProfileEdit)                 // PATCH  jobs/{id}
    case quickEditCharge(id: String, current: Double?, target: Double?) // PATCH jobs/{id} {quickEditCarCharge}
    case delete(id: String)                                    // DELETE jobs/{id}
    case reorder(orderedIDs: [String])                         // PATCH  jobs {orderedIds}
    case select(id: String)                                    // PATCH  jobs {selectedId}

    public var method: String { get }
    public var pathSuffix: String { get }   // "jobs" or "jobs/<percent-encoded id>"
    public var jobID: String? { get }       // the Job it touches; nil for create/reorder
    public var isOptimistic: Bool { get }   // false for create and duplicate
    public func body() throws -> Data?      // nil for delete
}
```

- [ ] **Step 1: Write failing tests**:
  - `SiteJobTests.decodesWebPayload`: decode this JSON and expect `SiteJobsSnapshot(jobs:)` to give profiles ordered `["car","dishwasher"]`, `selectedProfileID == "dishwasher"`, `lastEVProfileID == "car"`, and car capacity `60`. Unknown keys such as `createdAt` are ignored.
    ```json
    {"jobs":[{"id":"dishwasher","name":"Wash the dishes","kind":"appliance","energyKwh":5,"durationHours":2,"carSettings":null,"size":null,"actionVerb":null,"symbol":"dishwasher.fill","sortOrder":1,"isSelected":true,"isLastEv":false,"createdAt":"2026-11-28T00:00:00.000Z","updatedAt":"2026-11-28T00:00:00.000Z"},
             {"id":"car","name":"Charge the car","kind":"car","energyKwh":40,"durationHours":4.9,"carSettings":{"capacityKwh":60,"initialStateOfCharge":20,"targetStateOfCharge":80,"chargingLevel":"level2"},"size":null,"actionVerb":null,"symbol":null,"sortOrder":0,"isSelected":false,"isLastEv":true}]}
    ```
  - `SiteJobTests.noSelectedRowFallsBackToFirst`: every `isSelected` is false → `selectedProfileID` is the first by `sortOrder`. An empty list → `nil`.
  - `SiteJobRequestTests`: for each case, assert `method`, `pathSuffix` and the decoded body dictionary:
    - `.create(NewProfile(name:"Pool", kind:.custom, energyKwh:4, durationHours:2, size:.medium))` → `POST`, `"jobs"`, body has `name, kind, energyKwh, durationHours, size:"medium"` and `carSettings`/`actionVerb`/`symbol` as `null`.
    - `.update(id:"a b", edit: ProfileEdit(energyKwh:5, durationHours:3, updatesSize:true))` → `PATCH`, `"jobs/a%20b"`, body `{"energyKwh":5,"durationHours":3,"size":null}`. Keys not set in the edit are **absent**, and `size` is present as `null` only when `updatesSize`.
    - `.quickEditCharge(id:"car", current:25, target:nil)` → body `{"quickEditCarCharge":{"current":25}}`.
    - `.delete` → `DELETE`, `body() == nil`. `.reorder` → `{"orderedIds":[...]}`. `.select` → `{"selectedId":"car"}`. `.duplicate` → `POST "jobs"`, `{"duplicateFromId":"car"}`.
  - `ProfileDraftTests.nameLongerThan120IsInvalid`: 121 characters → `isValid == false`; 120 → `true`.
- [ ] **Step 2:** Run `./cmd/ios-app/run-core-tests.sh`. Expected: FAIL to compile (types missing).
- [ ] **Step 3:** Implement the interfaces above. `SiteJobRequest.body()` uses `JSONEncoder` with hand-written `encode(to:)` on private body structs, so absent keys stay absent and an explicit `size: null` is written with `encodeNil`. Percent-encode the id the way `PWUsageAPI.makeSiteURL` encodes the site id.
- [ ] **Step 4:** Run `./cmd/ios-app/run-core-tests.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ios): add Smart Shift Job wire model and requests`.

---

### Task 3: Core — `JobsSyncState` optimistic reducer

**Files:**
- Create: `LoadTiming/JobsSyncState.swift`
- Create: `LoadTiming/SiteJobsSnapshot+Apply.swift`
- Test: `Tests/PWUsageCoreTests/LoadTiming/JobsSyncStateTests.swift`, `SiteJobsSnapshotApplyTests.swift`

**Interfaces:**
- Consumes: `SiteJob`, `SiteJobsSnapshot`, `SiteJobRequest` (Task 2); `CarChargeSteps`, `LoadTimingEstimator`.
- Produces:

```swift
extension SiteJobsSnapshot {
    /// The local guess for an optimistic request; create/duplicate return self unchanged.
    public func applying(_ request: SiteJobRequest) -> SiteJobsSnapshot
}

public struct PendingJobOperation: Equatable, Sendable {
    public let id: Int
    public var request: SiteJobRequest
    public var isInFlight: Bool
}

public struct JobsSyncState: Equatable, Sendable {
    public private(set) var confirmed: SiteJobsSnapshot?
    public private(set) var pending: [PendingJobOperation]
    public var displayed: SiteJobsSnapshot? { get }        // confirmed with every pending request applied in order
    public init(confirmed: SiteJobsSnapshot? = nil)
    @discardableResult public mutating func enqueue(_ request: SiteJobRequest) -> Int   // returns op id
    public mutating func nextToSend() -> PendingJobOperation?  // nil if one is already in flight; marks first as in flight
    public mutating func succeeded(_ id: Int, jobs: [SiteJob])
    public mutating func failed(_ id: Int)
    @discardableResult public mutating func fetched(_ jobs: [SiteJob]) -> Bool  // false (ignored) while pending is non-empty
}
```

`applying` rules, which mirror `SmartShiftJobsRepo`:
- **update:** same field rules as the old `LoadProfileStore.editProfile`. Name is trimmed if set. Size is replaced when `updatesSize`, or when it's non-nil. Verb and symbol are trimmed if set, with empty → nil. Car settings change only on a car Job.
- **quickEditCharge:** `CarChargeSteps.settings(…settingCurrent:)`, then `settingTarget:`. When `LoadTimingEstimator.carChargeEstimate(...)?.batteryKwh > 0`, energy and duration come from that estimate.
- **delete:** remove the Job. If it was selected, select the first remaining. If it was the last EV, use the new selection if it's a car, else the first car.
- **reorder:** reorder by the IDs. Leave it unchanged if the set of IDs doesn't match.
- **select:** set `selectedProfileID`. If the Job is a car, also set `lastEVProfileID`.
- Any request whose `jobID` isn't in the snapshot leaves it unchanged.

`enqueue` collapse rule: a `.quickEditCharge` for job X replaces the **last** pending, **not in flight** `.quickEditCharge` for X, but only when no other operation sits after it. The replacement takes the newer `current`/`target`, keeping the older value for any field the newer one leaves nil.

`failed` rule: remove the operation and every later pending operation with the same `jobID`.

- [ ] **Step 1: Write failing tests** (`JobsSyncStateTests`). Start from a confirmed snapshot built from the six starter Jobs as `SiteJob`s (write a test helper `SiteJob.starters()` from `LoadProfileDefaults.defaultProfiles`, with `sortOrder` set to the index, `car` selected and `car` as last EV):
  - `optimisticEditShowsImmediately`: enqueue `.quickEditCharge(id:"car", current:30, target:nil)` → `displayed` car initial is `30`; `confirmed` car initial is still `20`.
  - `quickEditTapsCollapse`: enqueue 25, then 30, then 35 (current), without calling `nextToSend` → `pending.count == 1`, and its request's current is `35`.
  - `inFlightEditIsNotCollapsed`: enqueue 25, call `nextToSend()`, enqueue 30 → `pending.count == 2`.
  - `lateReplyDoesNotOverwriteNewerTaps`: enqueue 25 and send it, enqueue 30. `succeeded(firstID, jobs: <server list with car at 25>)` → `displayed` car is `30`, `confirmed` car is `25`, and `pending.count == 1`.
  - `failureRollsBackAndDropsDependents`: enqueue an update to car (send it), then a quick-edit to car, then `.select(id:"washer")`. `failed(firstID)` → only the select remains, and `displayed` car equals `confirmed` car.
  - `oneInFlightAtATime`: two ops enqueued; `nextToSend()` returns the first, and a second `nextToSend()` returns `nil` until `succeeded`.
  - `fetchIgnoredWhilePending`: with one pending op, `fetched(otherJobs)` returns `false` and `confirmed` is unchanged. With none pending, it returns `true` and `confirmed` is replaced.
- [ ] **Step 2: Write failing tests** (`SiteJobsSnapshotApplyTests`):
  - `deletingSelectedSelectsFirst`: delete `car` (selected and last EV) → selection `dishwasher`, `lastEVProfileID == nil` (no other car).
  - `deletingLastEVPicksAnotherCar`: snapshot with cars `car` and `car2`, `dishwasher` selected. Delete `car` → `lastEVProfileID == "car2"`.
  - `selectingCarSetsLastEV` and `selectingApplianceKeepsLastEV`.
  - `reorderMismatchIsIgnored`.
  - `quickEditKeepsTargetAtLeastCurrent`: current `90`, target `80` → target `90`.
- [ ] **Step 3:** Run `./cmd/ios-app/run-core-tests.sh`. Expected: FAIL (missing types).
- [ ] **Step 4:** Implement both files.
- [ ] **Step 5:** Run `./cmd/ios-app/run-core-tests.sh`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(ios): add optimistic sync rules for Smart Shift Jobs`.

---

### Task 4: Core — server-backed `LoadProfileStore`, cache, transport protocol

**Files:**
- Create: `LoadTiming/SmartShiftJobsTransport.swift`
- Create: `LoadTiming/SiteJobsCache.swift`
- Rewrite: `LoadTiming/LoadProfileStore.swift`. Remove UserDefaults persistence, `schemaVersion`, the v1→v2 rename and the legacy clamp. Keep `legacyStorageKey`.
- Rewrite tests: `LoadProfileStoreTests.swift`, `LoadProfileStoreTests+Cars.swift`, `LoadProfileStoreTests+Templates.swift`. Replace `ProfileStoreFixture` with a fake-transport fixture.
- Create: `Tests/PWUsageCoreTests/Support/FakeJobsTransport.swift`
- Modify: `LoadTiming/README.md`

**Interfaces:**
- Consumes: Tasks 2–3.
- Produces:

```swift
public protocol SmartShiftJobsTransport: Sendable {
    func fetchJobs(siteID: String) async throws -> [SiteJob]
    func send(_ request: SiteJobRequest, siteID: String) async throws -> SiteJobsResult
}

public struct SiteJobsCache: Sendable {
    public static func key(siteID: String) -> String        // "pwusage.jobsCache.v1.<siteID>"
    public init(userDefaults: UserDefaults)
    public func load(siteID: String) -> (jobs: [SiteJob], savedAt: Date)?
    public func save(_ jobs: [SiteJob], siteID: String, at: Date)
}

public enum JobsLoadState: Equatable, Sendable {
    case loading            // no cache, first fetch running
    case loaded
    case showingCached      // fetch failed; cached list on screen
    case failed             // fetch failed, no cache
}

@MainActor public final class LoadProfileStore: ObservableObject {
    public static let legacyStorageKey = "pwusage.loadProfiles.v1"
    public static let refreshInterval: TimeInterval = 60
    public let siteID: String
    @Published public private(set) var profiles: [LoadProfile]
    @Published public private(set) var selectedProfileID: String?
    @Published public private(set) var lastEVProfileID: String?
    @Published public private(set) var loadState: JobsLoadState
    /// Readable text for the last failed write; the view clears it after showing it.
    @Published public var lastError: String?
    public let chargeSource: any CarChargeSource

    public init(siteID: String, transport: any SmartShiftJobsTransport, cache: SiteJobsCache,
                chargeSource: any CarChargeSource = ManualCarChargeSource(), now: @escaping @Sendable () -> Date = { Date() })

    public func refreshIfStale() async     // fetches when no fetch/cache within refreshInterval
    public func refresh() async            // always fetches

    // Awaited (not optimistic): return the saved Job from the server.
    public func addProfile(_ new: NewProfile) async throws -> LoadProfile
    public func createCarProfile(name: String, settings: CarLoadSettings, symbol: String?) async throws -> LoadProfile
    public func duplicateProfile(id: String) async throws

    // Optimistic: validate locally (throw LoadProfileError synchronously), enqueue, return.
    public func editProfile(id: String, edit: ProfileEdit) throws
    public func deleteProfile(id: String) throws
    public func selectProfile(id: String) throws
    public func updateCarCharge(id: String, current: Double?, target: Double?) throws
    public func moveProfiles(fromOffsets: IndexSet, toOffset: Int)

    // Unchanged read helpers: profile(id:), carProfiles, canEditCharge, syncChargesFromSource()
}
```

Behavior:
- **init:** loads the cache. If a cache exists, `loadState = .loaded` with the cached snapshot. If not, `.loading` and empty `profiles`.
- **Fetch success:** `state.fetched`. If applied, publish, save the cache, set `.loaded`. Fetch failure: `.showingCached` if anything is on screen, else `.failed`.
- **Queue:** after any enqueue, one drain `Task` sends `nextToSend()` until it's empty.
  - On success: `succeeded`, then save the cache with the response's `jobs`.
  - On failure: `failed`, then set `lastError`. It's the `PWUsageAPIError.requestRejected` message when present, else `Couldn't save. Check your connection and try again.`
  - A 404 (`requestRejected(statusCode: 404, _)`) also calls `refresh()` once.
  - `signInRequired` is surfaced through `lastError` like the others. The app's existing session handling notices on its next poll.
- **Awaited creates** enqueue too, so they stay ordered behind pending edits. The method awaits that op's completion (keep a continuation per op ID) and returns `result.job!.profile`, or throws the transport error.
- **Validation** = the old `validate(_:)`, plus the 120-character name cap.
- **`syncChargesFromSource()`** enqueues `.quickEditCharge` for each car whose source value differs. A manual source is a no-op, as before.
- **Publishing:** `profiles`, `selectedProfileID` and `lastEVProfileID` are republished from `state.displayed` after every state change.

- [ ] **Step 1: Write `FakeJobsTransport`**. It's an actor holding a server-side `[SiteJob]` list and applies requests with `SiteJobsSnapshot.applying` (create appends with a UUID; duplicate inserts after the source). It records the requests sent, can be told to fail the next N sends with a given error, and can be gated: `holdNextSend()` / `releaseHeldSend()` let a test interleave taps with a reply in flight.
- [ ] **Step 2: Write failing tests**. Port the old store tests to the async API where they still apply (create, edit, delete, select, duplicate, move, car charge stepping, template-created Jobs). Drop the persistence and legacy-migration tests. Add:
  - `loadsFromServer`: fake has the starters → after `refresh()`, profiles match and `loadState == .loaded`.
  - `showsCacheThenServer`: cache holds `[dishwasher]`, the server holds the starters → right after init, `profiles` is `[dishwasher]`; after `refresh()`, it's the starters.
  - `refreshIfStaleThrottles`: two `refreshIfStale()` calls 30 s apart (injected `now`) → 1 fetch; a third at 61 s → 2 fetches.
  - `fetchFailureWithCacheShowsCached` / `fetchFailureWithoutCacheFails`.
  - `emptyServerListIsLoadedNotFailed`: server `[]` → `loadState == .loaded`, `profiles == []`.
  - `failedWriteRollsBackAndReports`: fake fails the next send with `.requestRejected(statusCode: 400, message: "Job name must be 1 to 120 characters.")`. `selectProfile(id:"washer")` → shows `washer` at once, then reverts to `car` with `lastError` set to that message.
  - `offlineWriteUsesGenericMessage`: the failure is `URLError(.notConnectedToInternet)` → `lastError == "Couldn't save. Check your connection and try again."`
  - `notFoundTriggersRefetch`: failure `.requestRejected(statusCode: 404, message: nil)` → the fake records one extra `fetchJobs`.
  - `rapidQuickEditsSendLatestOnly`: hold the first send, step current to 25/30/35, release → the fake receives exactly 2 quick-edit sends (25, then 35), and the final profile shows 35.
  - `writeResponseUpdatesCache`: after a successful select, `SiteJobsCache.load(siteID:)` has `washer` selected.
  - `eachSiteHasItsOwnStoreAndCache`: two stores, sites `a` and `b`, one shared defaults suite. A write on `a` never changes `b`'s cache key.
  - `nameOver120Throws`: `editProfile` with a 121-character name throws `LoadProfileError.invalidProfile` synchronously and sends nothing.
- [ ] **Step 3:** Run `./cmd/ios-app/run-core-tests.sh`. Expected: FAIL.
- [ ] **Step 4:** Implement the store, cache and protocol. Update `LoadTiming/README.md`: Jobs live on the server, the store is a per-site optimistic cache, and the file list now includes `SiteJob`, `SiteJobRequest`, `JobsSyncState` and `SiteJobsCache`.
- [ ] **Step 5:** Run `./cmd/ios-app/run-core-tests.sh`. Expected: PASS. The app target won't compile until Tasks 5–6; that's expected on this commit.
- [ ] **Step 6: Commit** `feat(ios): keep Smart Shift Jobs on the server in LoadProfileStore`.

---

### Task 5: App — live and demo transports, legacy key removal

**Files:**
- Create: `cmd/ios-app/PWUsage/Networking/PWUsageAPI+SmartShiftJobs.swift`
- Modify: `cmd/ios-app/PWUsage/Networking/PWUsageAPI+Conformances.swift` (`extension PWUsageAPI: SmartShiftJobsTransport {}`)
- Create: `cmd/ios-app/PWUsage/Demo/DemoAPI+SmartShiftJobs.swift`
- Modify: `cmd/ios-app/PWUsage/Authentication/AppLaunchMaintenance.swift`
- Test: `cmd/ios-app/PWUsageTests/SmartShiftJobsAPITests.swift`, `AppLaunchMaintenanceTests.swift`, `DemoSmartShiftJobsTests.swift`

**Interfaces:**
- Consumes: `SmartShiftJobsTransport`, `SiteJobRequest`, `SiteJobsResult` (Tasks 2, 4).
- Produces: `PWUsageAPI` and `DemoAPI` both conform to `SmartShiftJobsTransport`.

- [ ] **Step 1: Write failing tests**:
  - `SmartShiftJobsAPITests`: use the stub-`URLProtocol` pattern from the existing `PWUsageAPI` tests (find it with `grep -rln "URLProtocol" cmd/ios-app/PWUsageTests`).
    - `fetchJobs(siteID:"s1")` sends `GET /api/site/s1/jobs` and decodes `{"jobs":[]}`.
    - `send(.select(id:"car"), siteID:"s1")` sends `PATCH /api/site/s1/jobs` with `Content-Type: application/json` and no `Origin` header.
    - A 400 `{"error":"Invalid job kind."}` throws `.requestRejected(statusCode:400, message:"Invalid job kind.")`.
  - `AppLaunchMaintenanceTests.removesLegacyJobsKey`: defaults hold `pwusage.loadProfiles.v1` → after `run(...)` it's gone. A second run is a no-op.
  - `DemoSmartShiftJobsTests`: `DemoAPI().fetchJobs(siteID:)` returns the six starters. `send(.create(...))` returns a `job` and a list of 7. A fresh `DemoAPI` returns 6 again (in memory only, never persisted).
- [ ] **Step 2:** Run `PWUSAGE_TEST_TIMEOUT_SECONDS=600 ./cmd/ios-app/run-tests.sh --quick`. Expected: FAIL. If the app target doesn't build after Task 4, do Steps 3–4 and Task 6's call-site changes together before running.
- [ ] **Step 3:** Implement the live transport.
  - Build the URL with `makeSiteURL(siteID:, suffix: request.pathSuffix)`.
  - Set `httpMethod`. When `body()` is non-nil, set `Content-Type: application/json` and the body.
  - Call `perform`, then decode `SiteJobsResult` with `JSONDecoder`. A decode failure throws `PWUsageAPIError.invalidResponse`.
- [ ] **Step 4:** Implement the demo transport. Keep a `SiteJob` list in memory, seeded from `LoadProfileDefaults.defaultProfiles`, and apply requests with `SiteJobsSnapshot.applying` (create appends with a UUID; duplicate copies). No network. Add `SmartShiftJobsTransport` to `DemoAPI`'s conformance list.
- [ ] **Step 5:** In `AppLaunchMaintenance.run`, add `defaults.removeObject(forKey: LoadProfileStore.legacyStorageKey)`. Confirm the `defaults` passed there is the same suite `PWUsageAppModel.userDefaults` uses. If not, remove the key from that suite instead.
- [ ] **Step 6:** Run `./cmd/ios-app/run-tests.sh --quick` (capped). Expected: PASS.
- [ ] **Step 7: Commit** `feat(ios): send Smart Shift Jobs through the Jobs API`.

---

### Task 6: App — wire the store into Smart Shift and handle loading, offline and errors

**Files:**
- Modify: `cmd/ios-app/PWUsage/App/PWUsageAppModel+Navigation.swift`
- Modify: `cmd/ios-app/PWUsage/Navigation/AppTabView.swift` (pass the site, add `.id(site.id)` on `LoadTimingView`)
- Modify: `cmd/ios-app/PWUsage/Views/LoadTiming/LoadTimingView.swift`, `LoadProfilesSheet.swift`, `CarQuickEditSheet.swift`, `LoadProfilesPreviews.swift`
- Modify: `Views/Solar/SolarForecastPreviews.swift`, `Views/Home/DashboardPreviews.swift`, and any other `LoadProfileStore(` call site (`grep -rn "LoadProfileStore(" cmd/ios-app/PWUsage`)
- Test: `cmd/ios-app/PWUsageTests/SmartShiftJobsPresentationTests.swift`

**Interfaces:**
- Consumes: `LoadProfileStore` (Task 4), transports (Task 5).
- Produces:

```swift
// PWUsageAppModel+Navigation.swift
func makeLoadProfileStore(siteID: String) -> LoadProfileStore   // transport = api as SmartShiftJobsTransport, cache = SiteJobsCache(userDefaults: userDefaults)

// Views/LoadTiming — pure mapping, unit-tested
enum SmartShiftJobsNotice: Equatable {
    case none
    case offline                       // "Showing saved Jobs. Changes need a connection."
    case unavailable                   // "Can't load your Jobs" + Retry
    static func from(_ state: JobsLoadState) -> SmartShiftJobsNotice   // .showingCached→.offline, .failed→.unavailable, else .none
}
```

If `api` isn't a `SmartShiftJobsTransport`, that's a programming error. Make `PWUsageApplicationAPI` refine `SmartShiftJobsTransport` so the cast isn't needed (check `PWUsageApplicationAPI`'s declaration and every conformer, including test doubles).

- [ ] **Step 1: Write the failing test** `SmartShiftJobsPresentationTests`: `SmartShiftJobsNotice.from` maps all four `JobsLoadState` cases as above.
- [ ] **Step 2:** Run `./cmd/ios-app/run-tests.sh --quick` (capped). Expected: FAIL.
- [ ] **Step 3:** Wire it up.
  - **`AppTabView`:** `LoadTimingView(..., profileStore: model.makeLoadProfileStore(siteID: site.id)).id(site.id)`.
  - **`LoadTimingView`:**
    - `.task(id: isSelected)`: when selected, `await profileStore.refreshIfStale()`.
    - `.refreshable` on the existing scroll container calls `await profileStore.refresh()`.
    - Show the `offline` note under the Job selector, as secondary text.
    - For `.unavailable`, show the `EmptyStateScreen` primitive with title `Can't load your Jobs` and a `Retry` button that calls `refresh()`, and skip evaluation.
    - For `.loading`, show the existing `LoadingCard`.
    - An `.alert` bound to `profileStore.lastError` (OK clears it).
    - `selectJob` keeps `try?`.
  - **`LoadProfilesSheet`:** save becomes `Task { … }`. Create/car-create/duplicate are `try await`. Disable the Save button while awaiting (use the existing `BusyButtonRule` / busy-button pattern). On success, `selectProfile(id:)`. Errors show in the sheet's existing error text. Edit, delete and move stay synchronous `try`.
  - **`CarQuickEditSheet`:** unchanged call (`try? store.updateCarCharge`). Add the same `lastError` alert.
  - **Previews:** use `DemoAPI()` as the transport and an in-memory `UserDefaults(suiteName:)`.
- [ ] **Step 4:** Run `./cmd/ios-app/lint.sh`, then the capped `./cmd/ios-app/run-tests.sh --quick`. Expected: lint clean, tests pass, zero warnings in the build log (`grep -c "warning:"` on the xcodebuild output is 0; fix any you see, including old ones).
- [ ] **Step 5: Commit** `feat(ios): load Smart Shift Jobs from the server for the selected home`.

---

### Task 7: Docs, egress, full verification, PR

**Files:**
- Modify: `cmd/ios-app/ARCHITECTURE.md`, only if the `LoadTiming` row needs wording ("server-synced Jobs").
- Modify: `docs/superpowers/specs/2026-11-10-job-templates-and-ev-quick-edit-design.md`. Add one line under the "Jobs remain on-device" bullets: `Superseded 2026-11-28: Jobs live on the server (see 2026-11-28-ios-jobs-server-sync-design.md).`
- Modify: `TODO.md`. Remove any entry about iOS/web Job parity. Add deferred items: per-user selection if households complain; an offline write queue if asked.
- Modify: `Authentication.md`, Workflow 3. Add `/api/site/[id]/jobs` to the list of existing APIs the native app calls with `site_auth`.

- [ ] **Step 1: Measure egress on Dev** (Supabase Dev MCP `execute_sql`). Take the Harrison site's id from `"Site"`, then run `select length(json_agg(t)::text) from "SiteLoadProfile" t where site_id = '<id>'`. Record the bytes per `GET /jobs` in the PR body, with the projection: fetches per user per day ≤ (tab opens / 60 s throttle).
- [ ] **Step 2:** Run every gate.
  - In `cmd/next-app`: `npm run lint && npm run typecheck && npm test -- --run && npm run build`.
  - Then `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-core-tests.sh`.
  - Then `PWUSAGE_TEST_TIMEOUT_SECONDS=<≈2× usual> ./cmd/ios-app/run-tests.sh`.
  - Expected: all pass, zero warnings.
- [ ] **Step 3: Commit** `docs: record server-synced Smart Shift Jobs`.
- [ ] **Step 4:** Push `feat/ios-jobs-server-sync-ios` and open a **draft** PR against `feat/ios-jobs-server-sync` (retarget to `main` after the web PR merges). The body covers:
  - what changed, and that phone Jobs are not migrated (beta)
  - the egress number
  - this on-device checklist, with `open /Users/kevm/github/pwusage-ios-jobs-sync/cmd/ios-app/PWUsage.xcodeproj`:
    - Harrison: a Job made on the web appears in iOS after a pull-to-refresh, and the reverse.
    - A second account on the shared home sees the same Jobs and selection.
    - Car quick-edit: tap +5% fast five times. It stays smooth and ends at the right value on the web.
    - Airplane mode: cached Jobs and the offline note show; a change rolls back with the alert.
    - Switch homes: each shows its own Jobs.
    - Demo mode: Jobs work, with no network calls.
    - Upgrading from a TestFlight build: the old phone Jobs are gone, and the server's Jobs show.
