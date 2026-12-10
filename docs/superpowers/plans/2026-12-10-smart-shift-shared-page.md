# Smart Shift Shared Page Implementation Plan (iOS)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One plain-language Smart Shift page for every job, with a title menu to switch jobs, a car's trips and map on its page, and no wrong answer flashing at launch.

**Architecture:** Pure rules (which answer to show, saved-plan validity, trip filtering, map fitting) go in `PWUsageCore`. App-side presentation turns an answer into copy. One `SmartShiftPage` view owns order, spacing and the width split, and each job supplies a supporting section. The coordinator owns the EV forecast state, the saved plan, trips and in-memory map stops.

**Tech Stack:** Swift, SwiftUI, MapKit, Swift Testing, iOS 18 minimum.

**Spec:** `docs/superpowers/specs/2026-12-10-smart-shift-shared-page-design.md`. Its copy and state tables are binding; read the sections each task names.

## Global Constraints

- Read `cmd/ios-app/AGENTS.md`, the README of each folder you edit, and the matching skill in `.agents/skills/`. Keep READMEs true in the same commit.
- No kWh, cushion, bank, cost-per-kWh or billing-cycle text on the main page. Voice: `docs/voice-and-terms.md`.
- Never save coordinates, distances or per-trip kWh to disk.
- Two columns at a content width of **640 pt** or more, and never at accessibility text sizes. Width only: no size class, idiom or orientation checks.
- Controls are at least 44 pt. `Color.emphasis` is the only emphasis color.
- iOS 18 minimum: guard newer APIs with `#available`.
- Before each commit, from the repo root: `./cmd/ios-app/lint.sh` reports zero violations and the build has zero compiler warnings. Never add a lint exception.
- Core tests: `./cmd/ios-app/run-core-tests.sh --filter <Suite>`. App tests: `PWUSAGE_TEST_TIMEOUT_SECONDS=600 ./cmd/ios-app/run-tests.sh --quick <Suite>`.
- Never read or print `.env` files. No server or web changes. Commit with `git -c commit.gpgsign=false commit`.

## Review Focus

- Two cars, and only one has a server plan: the other must never show the first car's plan (today's code falls back to `vehicles.first`). Task 3.
- A charge 7 or more days away: "Plug in Wed" would mean the wrong Wednesday, so add the date. Task 5.
- Sign-out or a home switch while a forecast or trips request is running: nothing is written or shown afterwards. Task 4.
- The job picked on this phone is deleted by someone else: the page moves to the first job, with no blank screen. Task 1.
- A long job name at large text in the title: it truncates and the menu stays tappable. Task 8.

---

## PR 1: the page (branch `feat/smart-shift-shared-page`)

### Task 1: The selected job belongs to this phone

**Files:**
- Create: `Packages/PWUsageCore/Sources/PWUsageCore/LoadTiming/JobPickStore.swift`
- Modify: `LoadProfileStore.swift`, `SiteJob.swift`, `SiteJobsSnapshot+Apply.swift`, `JobsSyncState.swift` and `SiteJobRequest`'s file in the same folder; `PWUsage/Networking/` jobs transport; `PWUsage/Demo/DemoAPI+SmartShiftJobs.swift`; `PWUsage/App/PWUsageAppModel+Session.swift`; `PWUsage/Views/Shared/PreviewDefaults.swift`
- Test: `PWUsageCoreTests/LoadTiming/JobPickStoreTests.swift`, `LoadProfileStoreTests`, `PWUsageTests/LoadTimingViewTests.swift`

(Paths in this plan are relative to `cmd/ios-app`.)

**Interfaces (produces):**

```swift
public struct JobPickStore: @unchecked Sendable {
    public init(userDefaults: UserDefaults)
    public static func key(siteID: String) -> String // "pwusage.smartShiftJob.v1.<siteID>"
    public func pick(siteID: String) -> String?
    public func save(_ jobID: String, siteID: String)
    public func removeAll()
}
```

`LoadProfileStore.init` gains `picks: JobPickStore`. `selectProfile(id:)` keeps its signature but saves locally and sends nothing. `selectedProfileID` is the saved pick when that job exists, otherwise the first job.

- [ ] **Step 1: Failing tests.** Selecting sends no transport request and survives a new store on the same defaults. A server list whose `isSelected` is another job doesn't change the pick. If a fetch no longer contains the picked job, `selectedProfileID` is the first job. If the job returns, the pick applies again. Two sites keep separate picks. `removeAll()` clears every site. With no pick, the first job is selected even when the server marks another.
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement. Remove the `.select` request and its wire code, `lastEVProfileID`, and the now-unused `isSelected`/`isLastEv` decoding. Cached lists written by older builds must still decode. `CarQuickEditSheet` falls back to the first car. Clear picks beside `SiteJobsCache(...).removeAll()` at sign-out.
- [ ] **Step 4:** Replace tests that asserted a refused pick rolls back; a pick can't be refused now. Run the core `LoadTiming` suites, `LoadTimingViewTests` and `PWUsageAppModelSignOutTests`; all pass.
- [ ] **Step 5:** Commit `feat(ios): keep the Smart Shift job pick on this phone`.

### Task 2: Edit the battery level the page shows

**Files:**
- Modify: `LoadProfileStore.swift` (`updateCarCharge`), `PWUsage/Views/LoadTiming/CarQuickEditSheet.swift`, its call site in `LoadTimingView.swift`
- Test: `LoadProfileStoreTests`

**Interfaces (produces):** `updateCarCharge(id: String, current: Double?, target: Double?, shownCurrent: Double? = nil) throws` and `CarQuickEditSheet(store:carID:shownCharge: Double?)`.

- [ ] **Step 1: Failing tests.** Saved level 70: `current: 70, shownCurrent: 55` sends one `quickEditCharge` with `current: 70`. `current: 70, shownCurrent: 70` sends nothing. `current: 70, shownCurrent: nil` sends nothing (as today). `target` only is unchanged.
- [ ] **Step 2:** Run; expect the first to fail.
- [ ] **Step 3:** Implement: skip only when the settings are unchanged **and** `current` is nil or equals `shownCurrent ?? current`. The sheet's current slider starts at `shownCharge`, snapped with `CarChargeSteps`, and follows the owner's edits after the first one. Opening and closing it sends nothing. A target edit sends only `target`, and never a target below the shown level. Remove the row of cars.
- [ ] **Step 4:** Run `LoadProfileStoreTests`; pass. Commit `fix(ios): edit a car's charge from the level on screen`.

### Task 3: Which answer a job shows, and the saved plan

**Files:**
- Create in `Packages/PWUsageCore/Sources/PWUsageCore/EvCalendar/`: `EvPlanSnapshot.swift`, `EvForecastState.swift`, `EvTripSummary.swift`
- Test: matching files in `PWUsageCoreTests/EvCalendar/`

**Interfaces (produces):**

```swift
public struct EvSavedTrip: Codable, Equatable, Sendable, Identifiable {
    // stableKey, vehicleJobID, date, startAt, endAt, title, excluded, chainedFromPrevious, skipReason
    public var id: String { stableKey }
    public init(_ trip: EvTripForecast)
}
public struct EvPlanSnapshot: Codable, Equatable, Sendable {
    public let forecast: EvCalendarForecast // saved without detectedCharge
    public let trips: [EvSavedTrip]
    public let savedAt: Date
    public init(forecast: EvCalendarForecast, trips: [EvSavedTrip], savedAt: Date)
    public func isUsable(for jobID: String, now: Date) -> Bool
}
public enum EvForecastState: Equatable, Sendable {
    case unsupported                    // no calendar API, such as the demo
    case waiting(saved: EvPlanSnapshot?)
    case loaded(EvCalendarForecast)
    case failed(saved: EvPlanSnapshot?)
    public var forecast: EvCalendarForecast? { get } // loaded or saved
}
public enum SmartShiftAnswerSource: Equatable, Sendable {
    case plan(EvVehicleChargePlan), estimate, waiting
    public static func resolve(job: LoadProfile, state: EvForecastState, now: Date) -> Self
}
public struct EvTripSummary: Equatable, Sendable {
    public let next: [EvSavedTrip] // up to three
    public let plannedCount: Int
    public let unlocatedCount: Int
    public init(trips: [EvSavedTrip], jobID: String, now: Date)
}
```

- [ ] **Step 1: Failing tests for `resolve`**, one per row of the spec's "Which answer a job shows" and "What a car shows" tables. Include: a non-car never waits; a car missing from `vehicles` gives `.estimate`, never another car's plan; a saved forecast with `hasCalendars == false` gives `.estimate` while waiting, at any age; `.unsupported` gives `.estimate`; `missing_efficiency` gives `.estimate`.
- [ ] **Step 2: Failing tests for the snapshot.** Usable while `charge1.endAt > now`, and not at or after it. Without a charge, usable only on the same calendar day in `forecast.timeZone` (test 23:59 and 00:01 in `America/Los_Angeles`). The round trip keeps the plan. The encoded JSON contains none of `distanceMiles`, `estimatedWallKwh`, `latitude`, `longitude`, and no `detectedCharge`.
- [ ] **Step 3: Failing tests for the trip summary.** Excluded, skipped, finished (`endAt <= now`) and other cars' trips are left out of `next` and `plannedCount`. `next` is ordered by start. `unlocatedCount` counts `location_not_found` trips that aren't excluded or finished.
- [ ] **Step 4:** Run; expect failures. Implement. Move `stableKey`'s rule into core so the app and saved trips share it.
- [ ] **Step 5:** Run the `EvCalendar` suites; pass. Update the domain README. Commit `feat(ios): choose and save a car's charging plan`.

### Task 4: Coordinator state, saved copy and trips

**Files:**
- Create: `PWUsage/State/EvCalendar/EvPlanStore.swift`
- Modify: `DashboardCoordinator.swift`, `+EvCalendar.swift`, `+LaunchCache.swift`; `PWUsage/Authentication/SolarSessionCleanup.swift`; `BillView.swift:155` if the property changes
- Test: `PWUsageTests/EvPlanStoreTests.swift`, `EvCalendarCoordinatorTests.swift`

**Interfaces:**
- Consumes: Task 3's types.
- Produces on the coordinator: `@Published var evForecastState: EvForecastState`, `var evCalendarForecast: EvCalendarForecast? { evForecastState.forecast }`, `@Published var evTrips: [EvSavedTrip]`, `func refreshEvTripsIfNeeded(force: Bool) async`.
- `EvPlanStore`: same shape as `SolarAnalysisStore` (`snapshot(for:)`, `save(_:for:)`, `remove(for:)`, `removeAll()`), in an `EvPlans` directory, with `.completeFileProtection` and excluded from backup.

- [ ] **Step 1: Failing tests.** A saved plan is published before any request returns. A request failure gives `.failed(saved:)`. A success saves. A result with no calendars replaces the saved trips with none. A forecast or trips answer that arrives after `authenticationInvalidated()` or `selectSite` is neither published nor saved. Cleanup removes the directory. An API that isn't an `EvCalendarAPI` gives `.unsupported` and writes nothing.
- [ ] **Step 2: Failing tests for trips.** `refreshEvTripsIfNeeded(force: false)` fetches once per forecast `generatedAt`, and not at all when the forecast has no calendars. `force: true` fetches again.
- [ ] **Step 3:** Run; expect failures. Implement. Keep the detected-charge prompt and notifications working only from a **loaded** forecast, never a saved one. Bill's planned-charge card keeps its behavior.
- [ ] **Step 4:** Run `EvPlanStoreTests`, `EvCalendarCoordinatorTests`, `DashboardCoordinatorCacheTests`, `PWUsageAppModelSignOutTests`; pass. Commit `feat(ios): restore the last charging plan at launch`.

### Task 5: The answer, in plain words

**Files:**
- Create in `PWUsage/Views/LoadTiming/`: `SmartShiftAnswer.swift`, `SmartShiftAnswer+Plan.swift`, `SmartShiftAnswer+Estimate.swift`
- Modify: `EvTripSwipeRow.swift` (`EvCalendarDateFormatting` takes `now:`; `reasonLabel`)
- Test: `PWUsageTests/SmartShiftAnswerTests.swift`

**Interfaces (produces):**

```swift
struct SmartShiftAnswer: Equatable {
    let headline: String
    var savings: String?
    var detail: String?
    var nextCharge: String?
    /// The title menu's second line; nil when there is no answer.
    var menuLine: String?

    static func plan(_ plan: EvVehicleChargePlan, plannedTripCount: Int, currencyCode: String,
                     timeZoneID: String, now: Date, locale: Locale) -> SmartShiftAnswer
    /// nil while the solar forecast is still loading.
    static func estimate(profile: LoadProfile, result: LoadTimingForecastEstimator.Result,
                         forecast: ForecastAvailability, refreshUnavailable: Bool,
                         inputs: SmartShiftPresentation.ScreenInputs) -> SmartShiftAnswer?
}
```

- [ ] **Step 1: Failing tests, one per row of the spec's two "Answer copy" tables**, asserting the exact strings. Also:
  - a charge today, tomorrow, in 6 days ("Plug in Wed at 7:00 PM") and in 7 days ("Plug in Wed, Dec 23 at 7:00 PM"), judged in the site's time zone, not the phone's;
  - "Plug in now" from `startAt` until `endAt`;
  - savings shown at 0.25 and hidden at 0.24;
  - `plannedTripCount: 0` uses the "usual driving" lines;
  - menu lines: "Wed at 7:00 PM", "Now", "No charge needed", and nil when blocked.
- [ ] **Step 2: Failing tests for blocked copy.** The headline is "Can't compare times right now", except `.noEnergyNeeded`, which is "Already charged". Details:

| Reason | Detail |
| --- | --- |
| refresh failed | Smart Shift couldn't refresh, so this could be out of date. |
| `.staleBalance` | Your energy data is more than an hour old. |
| no rate plan / `.missingTariff` | Add a rate plan so Smart Shift can compare costs. |
| `.incompleteBalance` | Some of this bill's energy data is missing. |
| `.noFittingRun`, past the bill's end | This job would run past the end of this bill. |
| `.noFittingRun`, otherwise | This job is longer than Smart Shift can plan for right now. |
| `.noEnergyNeeded` | Your car is at its target. |
| others | Check back in a little while. |

- [ ] **Step 3:** Run; expect failures. Implement, reusing `SmartShiftPresentation.Context` for verbs, times and safety. Cars use "Plug in". `reasonLabel` gives "Location not found" for `location_not_found` and "Over round-trip cap" for `over_driving_limit`.
- [ ] **Step 4:** Run the suite; pass. Commit `feat(ios): say when to start in plain words`.

### Task 6: Page pieces

**Files:**
- Create in `PWUsage/Views/LoadTiming/Page/`: `SmartShiftPage.swift`, `SmartShiftAnswerCard.swift`, `SmartShiftBatteryCard.swift`, `SmartShiftStartTimesSection.swift`, `SmartShiftTripsSection.swift`, `SmartShiftNotice.swift`, `SmartShiftPagePreviews.swift`
- Test: `PWUsageTests/SmartShiftPageTests.swift`

**Interfaces:**
- Consumes: `SmartShiftAnswer`, `EvTripSummary`, `SmartShiftChoice`.
- Produces:

```swift
enum SmartShiftPageLayout {
    static let twoColumnMinimumWidth: Double = 640
    static func usesTwoColumns(width: Double, isAccessibilitySize: Bool) -> Bool
}
/// Order and width split only. `primary` is the answer, battery and details; `supporting` is the trips or start times.
struct SmartShiftPage<Primary: View, Supporting: View>: View
enum SmartShiftNotice: Equatable {
    case outOfDate, calendarProblem(String), detectedCharge(EvDetectedChargePrompt)
    static func first(isOutOfDate: Bool, calendarProblem: String?, detected: EvDetectedChargePrompt?) -> Self?
}
struct SmartShiftBatteryLevel: Equatable { // "Battery now: about 70%", "Charging to 80%"
    init?(profile: LoadProfile, plan: EvVehicleChargePlan?)
    let percent: Double; let isEstimate: Bool; let target: Double
    var title: String { get }; var targetLine: String { get }
}
```

- [ ] **Step 1: Failing tests.** Two columns at 640 and not at 639.9; never at accessibility sizes. Notice priority follows the spec's order, with nil when nothing applies. Detected-charge copy for one and for two candidates. Battery title with and without "about": the plan's `estimatedSoc.source == "manual"` drops "about", as does having no plan. Trips row text "See all 7 trips", "See all trips" at zero, and "1 trip has no location we could find" / "2 trips have no location we could find".
- [ ] **Step 2:** Run; expect failures. Implement the pieces to the spec's "The page", "Battery card", "Start times section", "Trips section" (list only) and "Accessibility" sections, and the portrait and landscape mockups. Add a loading version of the page that keeps its shape. In two columns the left side scrolls by itself.
- [ ] **Step 3:** Previews: car with trips, car without a calendar, dishwasher, blocked, loading, largest text, and a 700 pt width.
- [ ] **Step 4:** Run the suite; pass. Commit `feat(ios): add the shared Smart Shift page pieces`.

### Task 7: The details sheet holds the numbers

**Files:**
- Modify: `SmartShiftDetailsView.swift`
- Create: `SmartShiftDetailsView+Plan.swift`, `SmartShiftBankSection.swift` (the tiles, chart and bar panel moved from `SmartShiftVerdictView`)
- Test: `PWUsageTests/SmartShiftDetailsTests.swift`

**Interfaces (produces):** `SmartShiftDetailsSnapshot` gains `content: .estimate(SmartShiftVerdict, …) | .plan(EvPlanDetails)` and `footer: SmartShiftDetailsFooter` (billing cycle, energy through, calculated, last calendar sync, forecast notes, attribution). `EvPlanDetails(plan:timeZoneID:currencyCode:locale:)` exposes the display rows for each charge.

- [ ] **Step 1: Failing tests for `EvPlanDetails`:** per charge, the time window, "20% → 80%", kWh, rate period, export cushion and grid kWh (zero rows left out), cost, and "Charging right before your trip" with `baselineCost`. Two charges give two groups; a plan with no charge gives none.
- [ ] **Step 2:** Run; expect failure. Implement. The chart's tap, return animation, haptics, announcements and reduced-motion behavior move unchanged. Plan details have no bank chart. Forecast notes keep the solar settings button, and the attribution keeps its link.
- [ ] **Step 3:** Run it with `SmartShiftSelectionTests`, `SmartShiftBarGeometryTests` and `SmartShiftGlanceableTests`; pass. Commit `feat(ios): move Smart Shift's numbers into the details sheet`.

### Task 8: Put the page together and remove the old cards

**Files:**
- Create: `PWUsage/Views/LoadTiming/Page/SmartShiftTitleMenu.swift`
- Modify: `LoadTimingView.swift`, `LoadTimingView+Presentation.swift`
- Delete: `EvCalendarForecastSection.swift`, `SmartShiftVerdictView.swift`, `SmartShiftBarTitle.swift`, and code left unused (the job picker, "better job" hint, `carSummary`, chip titles) with its tests
- Test: `PWUsageTests/SmartShiftTitleMenuTests.swift`, `LoadTimingViewTests.swift`

**Interfaces (produces):** `SmartShiftTitleMenu(jobs: [Item], selectedID: String?, answerInBar: String?, onSelect: (String) -> Void, onManage: () -> Void)`, with `Item { id, name, symbol, answer: String? }` and `static func items(jobs:answers:) -> [Item]`.

- [ ] **Step 1: Failing tests.** Items keep the home's order and carry each job's `menuLine`. Every job is priced even when the selected one is blocked. One job gives a plain title, and none gives "Smart Shift".
- [ ] **Step 2:** Run; expect failure. Implement to the spec's "Switching and toolbar", "Notices" and "Opening without a flash" sections:
  - every job goes through `SmartShiftAnswerSource.resolve`, then `SmartShiftPage`;
  - ••• menu: "Edit <job>", "EV Calendars" (cars, only with a calendar API), "Manage Jobs". Battery Saver keeps its accessory rule;
  - the answer shows under the job's name in the bar once the headline scrolls away;
  - a long name truncates to one line and the menu keeps a 44 pt target; keep the existing Mac natural-width rule;
  - trips load with `refreshEvTripsIfNeeded` only while a car with a calendar is on screen and the tab is selected; pull to refresh forces it;
  - the scheduled re-evaluation (`nextRefresh`) also fires when a plan's charge starts and ends;
  - reminder links still open their car. "See all" opens today's trips sheet, and `onForecastUpdated` also refreshes `evTrips`.
- [ ] **Step 3:** Run the app suites with `--quick`; pass. Build with zero warnings. Commit `feat(ios): one Smart Shift page for every job`.

### Task 9: Docs and proof for PR 1

**Files:** `docs/voice-and-terms.md`, READMEs touched by the moves, `PWUsageScreenshots/` if its steps changed.

- [ ] **Step 1:** Add "Plug in" and the page's lines to the voice guide. Correct its notes that say the bank chart is on the Smart Shift screen.
- [ ] **Step 2:** Run `./cmd/ios-app/lint.sh`, `./cmd/ios-app/run-core-tests.sh` and `./cmd/ios-app/run-tests.sh`; all pass.
- [ ] **Step 3:** Capture simulator screenshots of demo mode: the car and the dishwasher, portrait and landscape, default and largest text, dark mode, and iPad. Compare with the mockups and fix differences.
- [ ] **Step 4:** Commit `docs: describe the shared Smart Shift page`.

---

## PR 2: the map (branch `feat/smart-shift-map`, based on PR 1)

### Task 10: Fit the map, and keep stops in memory

**Files:**
- Create: `PWUsageCore/EvCalendar/EvMapFit.swift`, `PWUsage/State/EvCalendar/EvMapStops.swift`
- Modify: `DashboardCoordinator+EvCalendar.swift`
- Test: `EvMapFitTests.swift` (core), `EvCalendarCoordinatorTests.swift`

**Interfaces (produces):**

```swift
public struct EvMapRegion: Equatable, Sendable { public let center: EvLatLng; public let latitudeDelta, longitudeDelta: Double }
public enum EvMapFit {
    /// nil with no points. Adds 35% around the points and never spans less than 0.02 degrees.
    public static func region(home: EvLatLng?, stops: [EvLatLng]) -> EvMapRegion?
}
```

Coordinator: `@Published var evMapStops: EvMapStops?` (home, stops, fetchedAt; not `Codable`) and `refreshEvMapStopsIfNeeded(force: Bool) async`.

- [ ] **Step 1: Failing tests.** One point gives a 0.02 span centered on it. Home plus one stop contains both with margin. Points on both sides of the 180° meridian give a small span. No points give nil.
- [ ] **Step 2: Failing tests for stops.** Reused within 30 minutes and fetched again after. Fetched early when the set of planned trip keys changes or on `force`. Dropped on sign-out and home switch. A failure keeps earlier stops.
- [ ] **Step 3:** Implement; run; pass. Commit `feat(ios): fit and reuse trip map stops`.

### Task 11: The map under the trips

**Files:**
- Create: `PWUsage/Views/LoadTiming/Page/SmartShiftTripMap.swift`, `SmartShiftTripSelection.swift`
- Modify: `SmartShiftTripsSection.swift`, `SmartShiftPage.swift`, `LoadTimingView.swift`
- Test: `PWUsageTests/SmartShiftTripSelectionTests.swift`

**Interfaces (produces):** `struct SmartShiftTripSelection: Equatable { var tripKey: String?; mutating func tap(_ key: String); mutating func reconcile(with keys: [String]); func framedKeys(shown: [String]) -> [String] }`.

- [ ] **Step 1: Failing tests.** Tap selects; a second tap clears; tapping another moves. `framedKeys` is the selected trip alone, or all shown trips. `reconcile` clears a trip that's gone.
- [ ] **Step 2:** Implement to the spec's "PR 2" bullets and "Wide layout". The map fills a fixed-height card with the list over it; inset the map's content by the list's measured height so fitting and Apple's legal link use the uncovered part. In one column the map has no drag or zoom, and a tap on it opens the full map. In two columns the map fills the right side, the list is on the left, and drag and zoom work. No stops means the list alone. Reduce Motion skips the animation. Selection lives above the width split, so it survives resizing.
- [ ] **Step 3:** Run; pass. Commit `feat(ios): show a car's trips over their map`.

### Task 12: All trips, full screen

**Files:**
- Create: `PWUsage/Views/LoadTiming/Trips/EvTripsScreen.swift`, `EvTripsModel.swift` (the mutation queue moved out of `EvTripsMapSection`)
- Delete: `EvTripsMapSection.swift`
- Test: `PWUsageTests/EvTripsModelTests.swift`

**Interfaces (produces):** `@MainActor @Observable final class EvTripsModel` with `trips`, `focus: EvTripFocus` (`.all`, `.day(String)`, `.trip(String)`), `days`, and the existing exclude, combine and ignore operations.

- [ ] **Step 1: Failing tests.** Trips group by day in order. Focus on a day frames that day's planned stops plus home. Excluding the focused trip returns to `.all`. The queue keeps its behavior: quick repeated toggles send the last state, and a failure reloads.
- [ ] **Step 2:** Implement to the spec's "All trips, full screen": a full-screen map with the list in a sheet (small, medium, large detents, background interaction on) in one column, and a left panel in two columns. Skipped trips are dimmed with their reason. Closing returns to the same job.
- [ ] **Step 3:** Run the app suites with `--quick`; pass. Commit `feat(ios): browse every trip on a full-screen map`.

### Task 13: Proof for PR 2

- [ ] **Step 1:** Run lint, core tests and `./cmd/ios-app/run-tests.sh`; all pass.
- [ ] **Step 2:** Capture previews with sample stops: portrait, landscape, iPad, largest text, and a resize through 640 pt. Note that dragging, MapKit's legal link and real stops still need the owner's device check.
- [ ] **Step 3:** Update the READMEs and commit `docs(ios): describe the trip map`.
