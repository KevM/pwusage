# Day Records Route and Today Chart Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the multi-day 5-minute readings route to `/api/site/[id]/days` with totals, `final` and `missing` days. Plot 5-minute readings on the web Today chart. Add a Home preview and a day screen with a chart on iOS.

**Architecture:** The server reuses the existing `GET /api/mobile/solar-history` read path (`readEnergyDaysWithSettledCache` → `flowSlots`), moved to a site-scoped route. A new pure `lib/day-records.ts` holds the day serializer that both the new route and the remaining fill `POST` share. iOS already syncs these days into `SolarHistoryStore`. The chart reads that store through the coordinator and never fetches on its own.

**Tech Stack:** Next.js App Router + Vitest; SwiftUI + Swift Charts, Swift Testing/XCTest, `PWUsageCore` package.

**Spec:** `docs/superpowers/specs/2026-11-29-day-records-route-design.md` (read the "Revision after approval" and "Design" sections).

## Global Constraints

- Paging: at most **92 days** per response, with `nextFrom` = the day after the last returned day, or `null`.
- Response envelope unchanged: `{ version: 1, enabled: true, timeZone, days, nextFrom }`.
- Day statuses: `open | complete | gapped | empty | missing`.
- Signs: grid + import / − export; battery + charge / − discharge.
- Totals use `rollupDay` rules, rounded to 0.1 Wh. kW = Wh per 5-min slot × 12.
- `Cache-Control: private, no-store, max-age=0`. The route never calls Tesla.
- The TypeScript and Swift halves of the contract change in the same PR (root `AGENTS.md`).
- iOS: `./lint.sh` clean (`swiftformat --lint` + `swiftlint --strict`), zero compiler warnings. Fix any warnings you see, even pre-existing ones.
- Web: `npm run lint`, `npm run typecheck`, and `npx vitest --run` all pass in `cmd/next-app`.
- On-screen wording follows `docs/voice-and-terms.md` ("Usage", "Solar", "Grid", "Battery").
- Commit with `git -c commit.gpgsign=false commit`, ending messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Run git without a leading `cd`.
- Worktree: `/Users/kevm/github/pwusage-day-records` (branch `feat/day-records`). Copy `cmd/next-app/.env` from the main checkout before running web tests that need it.

## Review Focus

1. **DST days** (276/300 slots) in the route's missing-day synthesis, and in the iOS chart's x-axis and readout. Pinned in Task 1 and Task 5 tests.
2. **`changedSince` with no changes** must return `days: []` and **no `missing` days**. Otherwise the phone's watermark sync would treat absent days as present. Pinned in Task 2.
3. **The phone storing a `missing` day.** It must be skipped, or backfill stops retrying it, because `oldestDayMissingFlows` would see series present. Pinned in Task 4.
4. **Today with no readings yet** (just after midnight, or before the first import). The Home preview hides and the day screen shows an empty state, not a flat zero line. Pinned in Task 6/7.
5. **Forecast published for a different day, or no forecast at all.** No forecast line, and the axis ends at now. Pinned in Task 5.

---

### Task 1: Day serializer with totals, `final` and missing days

**Files:**
- Create: `cmd/next-app/src/lib/day-records.ts`
- Test: `cmd/next-app/src/lib/day-records.test.ts`

**Interfaces:**
- Consumes: `EnergyHistoryDay` (`lib/prototypes/compact-history-store.ts`), `flowSlots` (`lib/energy-flow-slots.ts`), `formatSiteDate`, `parseSiteLocalDateToMidnight` (`lib/date-utils.ts`).
- Produces:
  ```ts
  export interface DayEnergyTotals { solarWh: number; loadWh: number; importWh: number; exportWh: number; chargeWh: number; dischargeWh: number }
  export type DayRecordJson = {
      day: string; dayStart: string; status: DayRecordStatus | 'missing'; final: boolean; fetchedAt: string | null;
  } & Partial<ReturnType<typeof flowSlots>> & { totals?: DayEnergyTotals };
  export function dayTotals(day: EnergyHistoryDay): DayEnergyTotals;
  export function dayIsFinal(day: EnergyHistoryDay, settledEmptyStarts: ReadonlySet<number>): boolean;
  export function dayRecordJson(day: EnergyHistoryDay, timeZone: string, settledEmptyStarts: ReadonlySet<number>): DayRecordJson;
  /** Every site-local date in [fromDay, throughDay] (YYYY-MM-DD, inclusive): the stored day's JSON, or a `missing` entry. */
  export function withMissingDays(stored: DayRecordJson[], fromDay: string, throughDay: string, timeZone: string): DayRecordJson[];
  ```

- [ ] **Step 1: Write failing tests** in `day-records.test.ts`:
  - `dayTotals sums samples with rollupDay's sign rules`: samples `{solar 10, load 4, grid 3, battery -2}` and `{solar 5, load 6, grid -1, battery 1}` → `{ solarWh: 15, loadWh: 10, importWh: 3, exportWh: 1, chargeWh: 1, dischargeWh: 2 }`.
  - `dayTotals rounds to 0.1 Wh`: solar 0.04 + 0.04 → `solarWh: 0.1`.
  - `dayTotals of an empty day is all zero`.
  - `dayIsFinal`: `complete` → true, `gapped` → true, `open` → false, `empty` with its `dayStart` ms in the set → true, `empty` not in the set → false.
  - `dayRecordJson keeps flowSlots output and adds final and totals`: deep-equal to `{ day, dayStart: iso, status, final, fetchedAt: iso|null, ...flowSlots(day), totals: dayTotals(day) }`.
  - `withMissingDays fills absent dates with missing entries in date order`: stored `2026-11-02` with range `2026-11-01..2026-11-03` → three entries, and 1 and 3 equal `{ day, dayStart: <site midnight iso>, status: 'missing', final: false, fetchedAt: null }` (no series or totals keys).
  - `withMissingDays uses site-local midnight across DST`: `America/Chicago`, range `2026-03-07..2026-03-09`, nothing stored → `dayStart`s `2026-03-07T06:00:00.000Z`, `2026-03-08T06:00:00.000Z`, `2026-03-09T05:00:00.000Z`.
- [ ] **Step 2:** Run `npx vitest --run src/lib/day-records.test.ts` in `cmd/next-app`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the five exports. `withMissingDays` walks dates with `Temporal.PlainDate` (as the solar-history route does) and keys stored entries by `day`.
- [ ] **Step 4:** Re-run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): day record serializer with totals, final and missing days`.

### Task 2: `GET /api/site/[id]/days`, with `mobile/solar-history` keeping only `POST`

**Files:**
- Create: `cmd/next-app/src/app/api/site/[id]/days/route.ts`, `cmd/next-app/src/app/api/site/[id]/days/route.test.ts`
- Modify: `cmd/next-app/src/app/api/mobile/solar-history/route.ts` (remove `GET`, use `dayRecordJson` in `POST`), `cmd/next-app/src/app/api/mobile/solar-history/route.test.ts` (move the GET `describe` out)
- Modify: `cmd/next-app/src/app/api/README.md` or the nearest README listing routes, if one exists (check; keep it accurate)

**Interfaces:**
- Consumes: Task 1 exports. `readEnergyDaysWithSettledCache` (`lib/settled-solar-archive-cache.ts`). `CompactHistoryStore.getEmptyDays(siteId, from, before, now)` → `{ dayStart, settled }[]`. `verifySiteAccess`, `SiteRepo.getSite`, `withRequestContext`.
- Produces: `GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse>` returning the spec's envelope.

- [ ] **Step 1: Move the existing GET tests** from `mobile/solar-history/route.test.ts` into `days/route.test.ts`. Rewrite each call to `GET(new Request('https://example.test/api/site/site-1/days?…'), { params: Promise.resolve({ id: 'site-1' }) })`, drop `siteId` from the query, and mock `CompactHistoryStore.getEmptyDays` (default `[]`). Update their expected days to include `final` and `totals`. Then add these failing tests:
  - `no query reads today only`: the read is called with `from` = today's site midnight and `end` = tomorrow's site midnight, and the response has one day.
  - `to bounds the range inclusively`: `from=2026-10-01&to=2026-10-03` → read `end` = midnight of `2026-10-04`.
  - `to after today is clamped to today`.
  - `to before from is 400` and `to without from is 400`.
  - `fills missing dates when changedSince is absent`: read returns only `2026-10-02` for range `10-01..10-03` → statuses `['missing','complete','missing']`.
  - `never adds missing days with changedSince`: `changedSince` set, read returns `[]` → `days: []`.
  - `missing days stop at the page`: 93 stored days → 92 returned, `nextFrom` = day 93, and no missing entries beyond day 92.
  - `marks settled empty days final`: `getEmptyDays` returns `{ dayStart: midnight('2026-10-02'), settled: true }` → that day `final: true`.
- [ ] **Step 2:** Run `npx vitest --run src/app/api/site/\[id\]/days`. Expected: FAIL.
- [ ] **Step 3: Implement** the route by moving the old GET body: `parseDay`, `parseInstant` and the paging logic. The site id comes from `params`. Query `getEmptyDays` once for the read window, and build the settled set from `+dayStart`. When `changedSince` is null, pass the serialized days through `withMissingDays(days, from, pageThrough)`, where `pageThrough` = the day before `nextFrom`, or the clamped `to`/today when `nextFrom` is null. Keep `export const dynamic = 'force-dynamic'` and `maxDuration = 60`. Remove `GET` from `mobile/solar-history/route.ts`, and make `POST` serialize with `dayRecordJson` (it needs `getEmptyDays` for its window too). Update the POST tests' expected days.
- [ ] **Step 4:** Run `npx vitest --run src/app/api/site/\[id\]/days src/app/api/mobile/solar-history`. Expected: PASS.
- [ ] **Step 5:** Run `grep -rn "mobile/solar-history" cmd/next-app/src` and confirm that only POST callers and tests remain.
- [ ] **Step 6: Commit** `feat(api): serve day records at /api/site/[id]/days`.

### Task 3: Web Today chart at 5-minute resolution

**Files:**
- Modify: `cmd/next-app/src/lib/live-page-data.ts` (drop `getBucketedEnergyData` and `todayChartRows` from `readLiveTodayHistory` and `LiveTodayRepo`), `cmd/next-app/src/lib/live-page-data.test.ts`
- Modify: `cmd/next-app/src/app/site/[id]/live/page.tsx:147,206` (pass `todayRows`), `cmd/next-app/src/components/site/live/LiveDetailView.tsx` (keep prop name `todayChartRows`; it now receives raw rows)

**Interfaces:**
- Consumes: the existing `todayRows: EnergyData[]` (5-minute, from `getRawEnergyData`).
- Produces: `LiveTodayHistory` without `todayChartRows`.

- [ ] **Step 1: Update `live-page-data.test.ts`**: assert that `readLiveTodayHistory` makes no `getBucketedEnergyData` call (remove it from the repo fake so a call would throw) and returns no `todayChartRows`. Add a `TodayEnergyChart.test.tsx` case, `plots one point per 5-minute row`: 13 rows from 00:00–01:00 → the solar `path` `d` has 13 commands.
- [ ] **Step 2:** Run `npx vitest --run src/lib/live-page-data.test.ts src/components/site/live/TodayEnergyChart.test.tsx`. Expected: FAIL on the live-page-data assertion.
- [ ] **Step 3: Implement**: remove the bucketed read, and pass `rawEnergyRows` to `todayChartRows` in `page.tsx`.
- [ ] **Step 4:** Run the full web suite `npx vitest --run`, then `npm run lint && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(web): plot today's chart at 5-minute resolution`.

### Task 4: iOS contract, API path and store

**Files:**
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SolarForecast/MobileSolarHistory.swift`
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SharedModels/DayEnergyTotals.swift`
- Modify: `cmd/ios-app/PWUsage/Networking/PWUsageAPI.swift` (`fetchSolarHistory`), `cmd/ios-app/PWUsage/State/Solar/SolarHistoryStore*.swift` (wherever `store(days:in:maximumFetchedAt:)` lives)
- Modify: `cmd/ios-app/PWUsage/Demo/DemoFixtures+SolarHistory.swift` (days gain `final` and `totals`)
- Test: `cmd/ios-app/PWUsageTests/MobileSolarHistoryDecodingTests.swift`, `PWUsageTests/SolarHistoryStoreFlowsTests.swift`, the PWUsageAPI test file that covers `fetchSolarHistory` URLs (find it with `grep -rn fetchSolarHistory PWUsageTests`), and a new `Packages/PWUsageCore/Tests/PWUsageCoreTests/SharedModels/DayEnergyTotalsTests.swift`

**Interfaces:**
- Produces:
  ```swift
  public struct DayEnergyTotals: Codable, Equatable, Sendable {
      public let solarWh, loadWh, importWh, exportWh, chargeWh, dischargeWh: Double
      public static func sum(_ day: EnergyFlowDay) -> DayEnergyTotals   // server rules; nil slots skipped
  }
  // MobileSolarHistoryDay gains:
  //   Status.missing; public let final: Bool; public let totals: DayEnergyTotals?
  //   series decode as [] when status == .missing (keys absent); slotsMatchDays skips .missing days
  ```

- [ ] **Step 1: Write failing tests:**
  - Decoding: a `missing` day with no series keys decodes (`status == .missing`, `final == false`, `totals == nil`). A `complete` day decodes `final` and `totals`. A non-missing day without series still throws. A response mixing a 288-slot day and a `missing` day passes `slotsMatchDays`.
  - `DayEnergyTotalsTests.sumMatchesServerRules`: the same two samples as Task 1 → `(15, 10, 3, 1, 1, 2)`. A nil slot is skipped.
  - Store: `syncFlows` with a response holding a `missing` day stores nothing for that date, and `oldestDayMissingFlows` still reports it.
  - API: `fetchSolarHistory(siteID: "s 1", from: "2026-11-01", changedSince: nil)` requests path `/api/site/s%201/days` with query `from=2026-11-01` and no `siteId`.
- [ ] **Step 2:** Run `./run-core-tests.sh` and `PWUSAGE_TEST_TIMEOUT_SECONDS=120 ./run-tests.sh --quick` in `cmd/ios-app`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement**: decoder changes, `DayEnergyTotals`, URL via `makeSiteURL(siteID:suffix: "days")` plus the query items, and skipping `.missing` in the store's day merge.
- [ ] **Step 4:** Re-run both suites plus `./lint.sh`. Expected: PASS, lint clean, no warnings.
- [ ] **Step 5: Commit** `feat(ios): read day records from /api/site/[id]/days`.

### Task 5: Day chart presentation (pure)

**Files:**
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/DayChart/DayChartModel.swift`, plus a `README.md` in that folder (one paragraph: what it is, its consumers, its tests)
- Test: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/DayChart/DayChartModelTests.swift`

**Interfaces:**
- Consumes: `EnergyFlowDay`, `SolarForecastInterval`, `DayEnergyTotals`.
- Produces:
  ```swift
  public struct DayChartPoint: Equatable, Sendable { public let time: Date; public let solarKw, loadKw, gridKw, batteryKw: Double?; public let solarCoveredKw: Double? }
  public struct DayChartModel: Equatable, Sendable {
      public let dayStart: Date, axisEnd: Date
      public let points: [DayChartPoint]          // one per slot, through the last slot with any reading
      public let forecast: [(time: Date, kw: Double)]   // empty unless today and intervals overlap the day
      public let now: Date?                        // set only when the day is today
      public let yDomain: ClosedRange<Double>
      public let totals: DayEnergyTotals
      public var hasReadings: Bool { get }
      public init(day: EnergyFlowDay, forecast: [SolarForecastInterval], now: Date, timeZone: TimeZone)
      public func point(nearest time: Date) -> DayChartPoint?
  }
  ```
  (Make `forecast` a small `Equatable` struct rather than a tuple, so the model stays `Equatable`.)

- [ ] **Step 1: Write failing tests:**
  - `convertsWhPerSlotToKw`: solar 250 Wh → 3.0 kW.
  - `solarCoveredIsMinOfSolarAndLoad`: solar 3 kW, load 2 kW → covered 2. Solar nil → covered nil.
  - `gapsStayNil`: a nil load slot → `loadKw == nil`.
  - `dstDayHas300Slots` / `276Slots`: points are spaced 300 s apart, and the last point is ≤ dayStart + slots × 300.
  - `forecastOnlyForToday`: the same intervals with `now` on the next day → `forecast` empty, `now` nil.
  - `axisEndsAtLastPositiveForecastOrNow`: forecast power > 0 until 16:45 and now 11:00 → `axisEnd` 16:45. No forecast → `axisEnd` = now.
  - `yDomainIncludesNegativesAndForecastPeak`: an export of −2 kW and a forecast peak of 5.4 kW → the domain covers −2…5.4 with 10% headroom on top.
  - `noReadingsMeansHasReadingsFalse`: all-nil day → `hasReadings == false`.
  - `pointNearestSnapsToSlot`: 10:02:40 → the 10:05 slot, and 10:02:00 → the 10:00 slot.
- [ ] **Step 2:** Run `./run-core-tests.sh`. Expected: FAIL.
- [ ] **Step 3: Implement.** `totals = DayEnergyTotals.sum(day)`. Forecast points are each interval's `periodStart`, with kW clipped to [dayStart, dayStart + 1 day).
- [ ] **Step 4:** Run `./run-core-tests.sh && ./lint.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ios): day chart model`.

### Task 6: Coordinator publishes today's readings

**Files:**
- Create: `cmd/ios-app/PWUsage/State/Home/DashboardCoordinator+DayFlows.swift`
- Modify: `cmd/ios-app/PWUsage/State/Home/DashboardCoordinator.swift` (one `@Published var todayFlowDay: EnergyFlowDay?`), `DashboardCoordinator+Savings.swift` (after `syncFlows` completes, call `refreshTodayFlowDay()` next to `refreshSavings()`)
- Test: `cmd/ios-app/PWUsageTests/DashboardCoordinatorDayFlowsTests.swift` (follow the existing coordinator test fixtures in `PWUsageTests/Fixtures/`)

**Interfaces:**
- Consumes: `history.flowDays(scope:from:to:)`, `accountScopeID`, `selectedSiteID`, the site time zone from `live.response?.site.timezone`, and `syncSavingsFlowsIfNeeded`.
- Produces:
  ```swift
  func refreshTodayFlowDay() async            // reads today's site-local day from the store into todayFlowDay
  func dayScreenAppeared() async              // refreshTodayFlowDay() + the existing behind-server sync check when a bill response is loaded
  ```

- [ ] **Step 1: Write failing tests:** with a seeded `SolarHistoryStore` holding today's day → after `refreshTodayFlowDay()`, `todayFlowDay?.day == today`. With no stored day → nil. After a site change, `todayFlowDay` is cleared before the new site's read. After a flow sync, `todayFlowDay` reflects the newly synced slots.
- [ ] **Step 2:** Run `PWUSAGE_TEST_TIMEOUT_SECONDS=120 ./run-tests.sh --quick`. Expected: FAIL.
- [ ] **Step 3: Implement.** Guard against stale results using the `siteGeneration` pattern the file already uses. Also call `refreshTodayFlowDay()` wherever the coordinator handles a site switch and the first live load.
- [ ] **Step 4:** Re-run, then `./lint.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ios): publish today's readings from the history store`.

### Task 7: Day screen, Home preview and demo

**Files:**
- Create: `cmd/ios-app/PWUsage/Views/Day/DayEnergyView.swift` (screen), `DayEnergyChart.swift` (the Swift Charts chart, with a `compact: Bool` for the Home preview), `DayEnergyPreviews.swift`, `README.md` (what's here, its data source, and that the arrows are hidden until past days ship)
- Modify: `cmd/ios-app/PWUsage/Views/Home/DashboardView.swift` (`todayContent`: preview under the tiles, wrapped in a `NavigationLink` to `DayEnergyView`), `cmd/ios-app/PWUsage/Demo/*` so that demo `todayFlowDay` is populated
- Test: `cmd/ios-app/PWUsageTests/DayEnergyPresentationTests.swift` for any view-side formatting (readout strings, accessibility label). UI is verified via previews and the simulator.

**Interfaces:**
- Consumes: `DayChartModel(day:forecast:now:timeZone:)` (Task 5), `coordinator.todayFlowDay` and `dayScreenAppeared()` (Task 6), `coordinator.solarForecastPublication?.intervals`.

- [ ] **Step 1: Write failing tests** for the readout formatter: `readout(point:timeZone:)` → `"10:05 AM · Solar 3.0 kW · Usage 2.0 kW · Grid −0.5 kW · Battery 0.4 kW"`, where nil values show as `"—"`. And the chart's accessibility summary, e.g. `"Today: Solar 18.2 kWh, Usage 24.6 kWh"`.
- [ ] **Step 2:** Run `./run-tests.sh --quick`. Expected: FAIL.
- [ ] **Step 3: Implement:**
  - **Chart:** lines for solar, usage, grid and battery (battery dashed), the `AreaMark` for solar covered, a dotted forecast `LineMark`, a "now" `RuleMark`, and `chartOverlay` drag → `point(nearest:)` → readout. Compact mode shows solar and usage only, with no axes or overlay.
  - **Screen:** a date header (arrows built but `hidden`), the chart, and totals tiles reusing `TodayEnergyPresentation` styling. It calls `dayScreenAppeared()` in `.task`. With `!hasReadings`, it shows `EmptyCard`.
  - **Home:** the preview appears only when `todayFlowDay` has readings, with the accessibility identifier `home.today.chart`.
- [ ] **Step 4:** Run `./run-tests.sh` (Debug), then `./lint.sh`. Expected: PASS with zero warnings. Then build and run the demo in the simulator and screenshot Home and the day screen in light and dark modes.
- [ ] **Step 5: Commit** `feat(ios): today chart on Home and a day screen`.

### Task 8: Docs and full verification

**Files:**
- Modify: `TODO.md` (add the follow-ups: past days UI, move the fill POST, rename `MobileSolarHistory*`, drop `enabled`, dead routes), `cmd/ios-app/PWUsage/State/Solar` README if one exists, and `PWUsageCore/Sources/PWUsageCore/SolarForecast/README.md` (the history route moved)

- [ ] **Step 1:** Update the docs listed above.
- [ ] **Step 2:** Web: run `npx vitest --run && npm run lint && npm run typecheck`. Expected: all pass.
- [ ] **Step 3:** iOS: run `./run-tests.sh --full` and `./lint.sh`. Expected: pass, zero warnings.
- [ ] **Step 4: Commit** `docs: day records route and today chart`. Push the branch and open a draft PR.
