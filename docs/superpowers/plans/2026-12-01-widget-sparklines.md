# Widget Sparklines Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw the dashboard's day-so-far sparklines (with the dotted solar forecast) behind the
tiles of the small, medium and large Today's Energy widgets.

**Architecture:** The App Group widget snapshot (`TodayEnergySnapshot`) gains today's
`EnergyFlowDay` and today's corrected forecast intervals. The app writes them from
`DashboardCache`; the widget renders `PowerSparklines.daySoFar` from the snapshot, and its own
refresh tops the day up from the existing `/api/site/:id/days` endpoint when `/live` is newer.

**Tech Stack:** Swift 6, SwiftUI, WidgetKit, Swift Testing, `PWUsageCore` package.

**Spec:** `docs/superpowers/specs/2026-12-01-widget-sparklines-design.md`

## Global Constraints

- iOS only. No server or mobile-contract change.
- The widget never writes the app's selection file (`today-energy-v2.json`); widget data goes in
  `today-energy-widget-refresh.json` via `CachedRefresh`.
- Lint: `./cmd/ios-app/lint.sh` clean (`swiftformat --lint` + `swiftlint --strict`), zero compiler
  warnings. Budgets: 120-char lines, 500-line files, 50-line functions.
- Shared widget file stays well under ~30 KB with a full 288-slot day.
- **Deviation from spec, builder's call:** no v3 bump. New snapshot fields are optional so v2 files
  still decode; bumping would blank every installed widget until the app is opened. (Update the
  spec's "Shared today file" bullet to say so in Task 1.)
- Keep folder READMEs true (`PWUsageCore/Sources/PWUsageCore/SharedModels/README.md`).

## Review Focus

1. **Day rollover:** a stored day from yesterday next to today's totals must draw no sparkline, not
   yesterday's curve. → Task 1 test `sparklinesIgnoreAnotherDaysRecord`.
2. **Upgrade from an existing v2 file without the new keys** must still render totals.
   → Task 1 test `legacySnapshotWithoutFlowStillDecodes`.
3. **Logout or site switch during the days top-up** must not save the old site's day.
   → Task 3 test `topUpDiscardsResultAfterSelectionChanges`.
4. **Days fetch fails or returns `missing`** keeps the last curve and the fresh totals.
   → Task 3 test `topUpFailureKeepsCarriedDay`.
5. **Forecast from another day** (app saved yesterday's publication) must not overlay today.
   → Task 2 test `widgetForecastIsTrimmedToSiteDay`.

---

### Task 1: Core model — Codable day, snapshot fields, sparkline helpers

**Files:**
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SharedModels/EnergyFlowDay.swift`
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SharedModels/TodayEnergySnapshot.swift`
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/DayChart/TodayEnergySnapshot+Sparklines.swift`
- Modify: `cmd/ios-app/PWUsage/State/Home/DashboardCoordinator+DayFlows.swift` (use the new init)
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SharedModels/README.md`, spec doc
- Test: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/SharedModels/TodayEnergySnapshotTests.swift`

**Interfaces — Produces:**
- `EnergyFlowDay: Codable` (was `Decodable`).
- `EnergyFlowDay.init?(record: SiteDayRecord)` — `nil` when `record.status == .missing`; converts
  `[Double?]` → `[Float?]`. Replaces the inline conversion in `refreshTodayFlowDay()`.
- `EnergyFlowDay.lastReadingEnd: Date?` — `dayStart + (lastSlotWithAnyReading + 1) * 300`, `nil`
  when no slot has a reading (same rule as `PowerSparklines.lastReadingSlot`; make that private
  helper call a shared internal one rather than duplicating it).
- `TodayEnergySnapshot.flowDay: EnergyFlowDay?` and `.solarForecast: [SolarForecastInterval]?`,
  both `var`, both added as trailing defaulted `init` parameters (`= nil`).
- `TodayEnergySnapshot.sparklines: PowerSparklines` — `.empty` unless
  `flowDay?.day == energy.localDate`; otherwise `PowerSparklines.daySoFar(day:solarForecast:)` with
  `solarForecast ?? []`.
- `TodayEnergySnapshot.flowDayIsBehind: Bool` — true when `flowDay` is nil, for another day, or its
  `lastReadingEnd` is earlier than `energy.energyDataThrough`.

- [ ] **Step 1: Write failing tests** in `TodayEnergySnapshotTests`:
  - `snapshotRoundTripsFlowDayAndForecast` — encode/decode a snapshot with a 288-slot day and 3
    forecast intervals; decoded `==` original; encoded byte count `< 30_000`.
  - `legacySnapshotWithoutFlowStillDecodes` — decode a v2 JSON with no `flowDay`/`solarForecast`
    keys; `flowDay == nil`, `availability(at:) == .current`.
  - `sparklinesIgnoreAnotherDaysRecord` — `flowDay.day` = yesterday → `sparklines == .empty`.
  - `sparklinesMatchDashboardForToday` — equals `PowerSparklines.daySoFar(day:solarForecast:)`.
  - `flowDayIsBehindTracksLastReading` — last reading ends 12:00, `energyDataThrough` 12:00 →
    `false`; 12:05 → `true`; `flowDay == nil` → `true`.
  - `dayRecordConversion` — `EnergyFlowDay(record:)` maps values and returns nil for `.missing`.
- [ ] **Step 2:** `./cmd/ios-app/run-core-tests.sh --debug --filter TodayEnergySnapshotTests` → FAIL (compile).
- [ ] **Step 3:** Implement the interfaces above; switch `refreshTodayFlowDay()` to `EnergyFlowDay(record:)`.
  Update the SharedModels README line for `TodayEnergySnapshot` and the spec's v3 bullet.
- [ ] **Step 4:** Re-run core filter → PASS; run full `./cmd/ios-app/run-core-tests.sh` → PASS.
- [ ] **Step 5:** `./cmd/ios-app/lint.sh`, then commit `feat(ios): carry today's flow day and forecast in widget snapshot`.

### Task 2: App publishes the day and forecast to the widget

**Files:**
- Modify: `cmd/ios-app/PWUsage/State/Home/DashboardCache.swift`
- Modify: `cmd/ios-app/PWUsage/State/Home/DashboardCoordinator.swift` (`didSet` on
  `todayFlowDay` and `solarForecastPublication`)
- Test: `cmd/ios-app/PWUsageTests/TodayEnergyWidgetTests.swift` (new tests beside
  `widgetTracksLiveTotalsSelectionAndRevokedAccess`; split to `TodayEnergyWidgetTests+Flow.swift` if
  the file passes 400 lines)

**Interfaces:**
- Consumes: Task 1 snapshot fields.
- Produces: `DashboardCache.storeTodayFlow(_ day: EnergyFlowDay?, forecast: [SolarForecastInterval])`
  — keeps both in memory (not persisted in the app cache file) and calls `publishWidget()`.
  `publishWidget()` sets `flowDay` only when `day.day == site.localDate`, and `solarForecast` to
  intervals overlapping that local day (`[dayStart, next midnight)` in `site.timezone`), `nil` if none.
  The coordinator calls `cache?.storeTodayFlow(todayFlowDay, forecast: solarForecastPublication?.intervals ?? [])`
  from both `didSet`s when the value changed. Existing 15-minute reload throttle is unchanged.

- [ ] **Step 1: Write failing tests:**
  - `widgetSnapshotCarriesTodayFlowDay` — after `storeLive` + `storeTodayFlow(day, forecast:)`,
    `store.load()?.flowDay == day` and `solarForecast` non-empty.
  - `widgetForecastIsTrimmedToSiteDay` — forecast intervals for yesterday and today → only today's
    saved; only yesterday's → `solarForecast == nil`.
  - `widgetDropsFlowDayFromAnotherDay` — `day.day != site.localDate` → `flowDay == nil`.
- [ ] **Step 2:** `./cmd/ios-app/run-tests.sh --quick TodayEnergyWidgetTests` → FAIL.
- [ ] **Step 3:** Implement `storeTodayFlow` and the coordinator `didSet` calls.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Lint, commit `feat(ios): publish today's flow day and forecast to widgets`.

### Task 3: Widget refresh carries and tops up the day

**Files:**
- Modify: `cmd/ios-app/Shared/TodayEnergyWidgetRefresh.swift`
- Test: `cmd/ios-app/PWUsageTests/PWUsageAPIWidgetTests.swift` (uses `StubURLProtocol`)

**Interfaces:**
- Consumes: `flowDay`, `solarForecast`, `flowDayIsBehind`, `EnergyFlowDay(record:)`,
  `lastReadingEnd`, `SiteDaysResponse`, `MobileContractDecoder`.
- Behavior:
  - When building the snapshot from `/live`, carry `solarForecast` from the app's selection and
    `flowDay` from whichever of the cached refresh snapshot and the selection has the later
    `lastReadingEnd`.
  - If the result `flowDayIsBehind`, GET `/api/site/<id>/days?from=<energy.localDate>` (same
    session, app-version header, path encoding as `requestURL`). Use the record whose `day ==
    energy.localDate`; replace `flowDay` only if its `lastReadingEnd` is later than the carried one.
  - Any days-fetch error, non-2xx or `missing` record keeps the carried day; it never clears the
    snapshot (401/403 handling stays on `/live` only).
  - Re-check `store.load() == selection` after the days fetch before `save`; on mismatch return
    `store.load()` as `interpret` already does.
  - Fetch count: at most one `/live` plus one `/days` per refresh.

- [ ] **Step 1: Write failing tests:**
  - `widgetCarriesAppFlowDayAcrossLiveRefresh` — selection has a day ending at `energyDataThrough`;
    stub serves only `/live` (same `energyDataThrough`) → result `flowDay == selection.flowDay`,
    1 request.
  - `widgetTopsUpBehindFlowDay` — `/live` newer than the selection's day → 2 requests, second path
    `/api/site/preview/days`, `from` = local date; result and `CachedRefresh` hold the new day;
    `store.load() == selection` (selection file untouched).
  - `topUpFailureKeepsCarriedDay` — `/days` throws / returns 500 / returns `missing` → result has
    new totals and the carried day.
  - `topUpDiscardsResultAfterSelectionChanges` — stub's `/days` handler calls `store.clear()` first
    → result is `nil`, refresh file not written with the day.
- [ ] **Step 2:** `./cmd/ios-app/run-tests.sh --quick PWUsageAPIWidgetTests` → FAIL.
- [ ] **Step 3:** Implement; keep `interpret` under 50 lines by extracting `topUpFlowDay(_:selection:) async -> TodayEnergySnapshot`.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Lint, commit `feat(ios): widget tops up today's flow day from the days endpoint`.

### Task 4: Draw sparklines in all three widget sizes

**Files:**
- Modify: `cmd/ios-app/Shared/MetricTile.swift`, `cmd/ios-app/Shared/MetricTileSparkline.swift`
- Modify: `cmd/ios-app/Shared/TodayEnergyPresentation.swift` (`TodayEnergyWidgetContent`)
- Modify: `cmd/ios-app/Shared/TodayEnergySingleMetricContent.swift`
- Modify: `cmd/ios-app/Shared/TodayEnergyPreviewFixtures.swift` (add a sample `flowDay` + forecast:
  solar bell, steady home, grid import morning/evening, battery charge midday)
- Test: `cmd/ios-app/PWUsageTests/TodayEnergyWidgetTests.swift`, `TodayEnergyWidgetTests+Render.swift`

**Interfaces:**
- `MetricTileSparkline.Style { case card, compact, onFill }` with `var style = Style.card`.
  `card` = today's opacities (unchanged — the dashboard must look identical). `compact` = card
  values × ~0.7. `onFill` = white stroke ~0.35 / fill top ~0.18, forecast dots ~0.45, same leading
  fade. Tune in the render test output, light and dark.
- `MetricTile` draws the sparkline whenever `sparkline != nil`, choosing style from `surface` and
  `compact`; corner radius matches the tile (10 compact, 16 card); `onFill` draws full-bleed behind
  the content (no squircle), clipped to the tile frame.
- Widgets apply `TodayEnergyPresentation.applying(snapshot.sparklines, to: tiles)` (medium/large)
  and set `tile.sparkline` from `snapshot.sparklines` for the selected metric (small;
  index order matches `TodayEnergyMetric.index`).

- [ ] **Step 1: Write failing tests:**
  - `widgetTilesCarrySnapshotSparklines` — for a fixture with a flow day, medium and large tile
    arrays and the small selected tile have `sparkline == snapshot.sparklines.<metric>`; with
    `flowDay == nil`, all `nil`.
  - Extend `renderActualWidgetContentForVisualInspection` and `renderSmallWidgetSelections` to
    render the flow-day fixture in light and dark.
- [ ] **Step 2:** `./cmd/ios-app/run-tests.sh --quick TodayEnergyWidgetTests` → FAIL.
- [ ] **Step 3:** Implement; keep the app's `MetricTile` call sites unchanged.
- [ ] **Step 4:** Re-run → PASS; open the rendered PNGs and check: labels readable on every
  small-widget fill, compact tiles not busy, forecast dots visible on Solar, dashboard tiles unchanged.
- [ ] **Step 5:** Lint, commit `feat(ios): sparklines behind Today's Energy widget tiles`.

### Task 5: Full verification

- [ ] `./cmd/ios-app/run-core-tests.sh` → PASS.
- [ ] `./cmd/ios-app/run-tests.sh` (default Debug, all suites) → PASS, zero warnings.
- [ ] `./cmd/ios-app/lint.sh` → 0 violations.
- [ ] Hand off for on-device check with the worktree path and
  `open /Users/kevm/.t3/worktrees/pwusage/feat-ios-widget-sparklines/cmd/ios-app/PWUsage.xcodeproj`.
