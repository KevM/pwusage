import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Dashboard Coordinator Projection Tests")
struct DashboardCoordinatorProjectionTests {
    @Test("Today refresh with unchanged ETag keeps day and skips redundant site-days fetch")
    func unchangedTodayPreservesDayAndSkipsFetch() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let clock = DashboardTestClock()
        let dayStart = Self.midnight(for: clock.now, timeZone: .gmt)
        let firstDay = Self.makeDay(dayStart: dayStart, timeZone: .gmt, solarSlotWh: 1_200, filledSlots: 12)
        let api = ProjectionAPISpy(day: firstDay, etag: "etag-v1")
        let historyStore = SolarHistoryStore(directory: dir.appendingPathComponent("solar-history"))
        let siteStore = SiteStore(fileURL: dir.appendingPathComponent("site-store.json"))
        siteStore.storeSites([MobileSite(id: "site-1", name: "Home", utility: "Utility")])

        let coordinator = DashboardCoordinator(
            siteID: "site-1",
            api: api,
            now: { clock.now },
            cadenceNow: { clock.monotonicNow },
            timerInterval: nil,
            siteStore: siteStore,
            history: historyStore
        )
        await coordinator.refreshAll(trigger: .userGesture)
        #expect(coordinator.todayFlowDay?.day == firstDay.day)
        #expect((coordinator.todaySummary?.solarKwh ?? 0) > 0)
        #expect(api.todayRequests.last?.knownEtag == nil)

        // Second refresh sees `unchanged: true` with the prior ETag; `day` is preserved.
        api.nextUnchanged = true
        clock.advance(minutes: 30)
        await coordinator.refreshAll(trigger: .automaticRecovery)
        #expect(api.todayRequests.last?.knownEtag == "etag-v1")
        #expect(coordinator.today.response?.day == firstDay)
        #expect(coordinator.today.lastSuccess == clock.now)

        // Third refresh advances `day`, merging directly into SolarHistoryStore and revalidating bill.
        let updatedDay = Self.makeDay(dayStart: dayStart, timeZone: .gmt, solarSlotWh: 1_500, filledSlots: 24)
        api.nextStatus = .changed
        api.nextUnchanged = false
        api.nextDay = updatedDay
        api.nextEtag = "etag-v2"
        clock.advance(minutes: 10)
        await coordinator.refreshAll(trigger: .automaticRecovery)
        #expect(coordinator.today.response?.etag == "etag-v2")
        #expect(coordinator.todayFlowDay?.solarWh[20] == 1_500)
        #expect(api.billSiteIDs.count >= 2)
    }

    @Test("ETag resets when local date rolls over to the next site-local day")
    func etagResetsAtLocalMidnight() async {
        let clock = DashboardTestClock()
        let firstDayStart = Self.midnight(for: clock.now, timeZone: .gmt)
        let firstDay = Self.makeDay(dayStart: firstDayStart, timeZone: .gmt, solarSlotWh: 500, filledSlots: 6)
        let api = ProjectionAPISpy(day: firstDay, etag: "etag-day1")
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        await coordinator.refreshAll(trigger: .userGesture)
        #expect(coordinator.today.response?.etag == "etag-day1")

        clock.advance(minutes: 24 * 60)
        let nextDayStart = Self.midnight(for: clock.now, timeZone: .gmt)
        api.nextDay = Self.makeDay(dayStart: nextDayStart, timeZone: .gmt, solarSlotWh: 400, filledSlots: 6)
        api.nextEtag = "etag-day2"
        await coordinator.refreshAll(trigger: .automaticRecovery)
        #expect(api.todayRequests.count == 2)
        #expect(api.todayRequests[1].knownEtag == nil)
    }

    @Test("Projects todayCost and loadTiming from cached tariffs and today record")
    func projectsCostAndLoadTimingFromPrimitives() async throws {
        let zone = try #require(TimeZone(identifier: "America/Chicago"))
        // 2026-02-01T07:00:00Z is 2026-02-01T01:00:00 America/Chicago (OFF_PEAK at $0.10/kWh).
        let instant = Date(timeIntervalSince1970: 1_769_929_200)
        let dayStart = Self.midnight(for: instant, timeZone: zone)
        let day = Self.makeDay(
            dayStart: dayStart,
            timeZone: zone,
            solarSlotWh: 0,
            loadSlotWh: 1_000,
            gridSlotWh: 1_000,
            filledSlots: 12
        )
        let api = ProjectionAPISpy(day: day, timeZone: zone, etag: "etag-cost")
        let coordinator = DashboardCoordinator(
            siteID: "a",
            api: api,
            now: { instant },
            timerInterval: nil
        )
        await coordinator.refreshAll(trigger: .userGesture)
        coordinator.tariffs.response = try MobileContractDecoder.make().decode(
            SiteTariffsTimelineResponse.self,
            from: Data(TariffTimelineFixture.json.utf8)
        )

        let cost = try #require(coordinator.todayCost())
        #expect(abs(cost.importCharges - 1.2) < 1e-6)
        #expect(abs(cost.netCost - 1.2) < 1e-6)
        #expect(cost.currency == "USD")

        let timing = coordinator.loadTimingProjection(at: instant)
        #expect(timing.activeTariff == "Winter - Residential")
        #expect(timing.activeLoadTiming?.buyRate == 0.10)
    }

    @Test("Foreground power polls keep SiteStore in-memory power fresh for widget snapshots")
    func foregroundPowerPollsUpdateSiteStoreInMemory() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let clock = DashboardTestClock()
        let dayStart = Self.midnight(for: clock.now, timeZone: .gmt)
        let day = Self.makeDay(dayStart: dayStart, timeZone: .gmt, solarSlotWh: 500, filledSlots: 6)
        let api = ProjectionAPISpy(day: day, etag: "etag-power")
        api.nextSoc = 55
        let siteStore = SiteStore(fileURL: dir.appendingPathComponent("site-store.json"))
        siteStore.storeSites([MobileSite(id: "site-1", name: "Home", utility: "Utility")])
        let coordinator = DashboardCoordinator(
            siteID: "site-1",
            api: api,
            now: { clock.now },
            cadenceNow: { clock.monotonicNow },
            timerInterval: nil,
            siteStore: siteStore
        )
        coordinator.isForeground = true

        await coordinator.refreshPower(force: true)
        #expect(siteStore.power(siteID: "site-1")?.response.stateOfCharge == 55)

        // Second foreground poll updates SiteStore's in-memory SoC even when skipping disk persistence.
        api.nextSoc = 82
        clock.advance(minutes: 2)
        await coordinator.refreshPower(force: false)
        #expect(siteStore.power(siteID: "site-1")?.response.stateOfCharge == 82)
    }

    @Test("Unchanged tariff revalidation seeds SiteStore from an existing RatePlanTimelineStore entry")
    func unchangedTariffRevalidationSeedsSiteStore() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let clock = DashboardTestClock()
        let dayStart = Self.midnight(for: clock.now, timeZone: .gmt)
        let day = Self.makeDay(dayStart: dayStart, timeZone: .gmt, solarSlotWh: 500, filledSlots: 6)
        let timelineStore = RatePlanTimelineStore(directory: dir.appendingPathComponent("timelines"))
        let scope = SolarForecastSiteScope(accountScopeID: "acct-1", siteID: "a")
        let timeline = try MobileContractDecoder.make().decode(
            SiteTariffsTimelineResponse.self,
            from: Data(TariffTimelineFixture.json.utf8)
        )
        try await timelineStore.save(timeline, etag: "\"tariff-v1\"", scope: scope)

        let siteStore = SiteStore(fileURL: dir.appendingPathComponent("site-store.json"))
        siteStore.storeSites([MobileSite(id: "a", name: "Home", utility: "Utility")])
        #expect(siteStore.tariffs(siteID: "a") == nil)

        let api = UnchangedTariffProjectionSpy(day: day, etag: "etag-t1")
        let coordinator = DashboardCoordinator(
            siteID: "a",
            api: api,
            accountScopeID: "acct-1",
            now: { clock.now },
            cadenceNow: { clock.monotonicNow },
            timerInterval: nil,
            siteStore: siteStore,
            ratePlanTimelines: timelineStore
        )
        _ = try await coordinator.revalidateTariffTimeline()

        let seeded = try #require(siteStore.tariffs(siteID: "a"))
        #expect(seeded.timeline == timeline)
        #expect(seeded.etag == "\"tariff-v1\"")
    }

    @Test("Merging updated today flows recomputes cached savings without needing a flow sync")
    func mergingUpdatedTodayFlowsRecomputesSavings() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let clock = DashboardTestClock()
        let timeline = DemoFixtures.tariffs(asOf: clock.now)
        let siteID = timeline.siteId
        let zone = TimeZone(identifier: timeline.timezone) ?? .gmt
        let dayStart = Self.midnight(for: clock.now, timeZone: zone)
        let firstDay = Self.makeDay(
            dayStart: dayStart, timeZone: zone,
            solarSlotWh: 1_000, loadSlotWh: 1_000, gridSlotWh: 0, filledSlots: 12
        )
        let historyStore = SolarHistoryStore(directory: dir.appendingPathComponent("solar-history"))
        let timelineStore = RatePlanTimelineStore(directory: dir.appendingPathComponent("timelines"))
        try await timelineStore.save(
            timeline, etag: "\"demo-v1\"",
            scope: SolarForecastSiteScope(accountScopeID: "acct-1", siteID: siteID)
        )

        let api = UnchangedTariffProjectionSpy(day: firstDay, timeZone: zone, etag: "etag-s1")
        let coordinator = DashboardCoordinator(
            siteID: siteID,
            api: api,
            accountScopeID: "acct-1",
            now: { clock.now },
            cadenceNow: { clock.monotonicNow },
            timerInterval: nil,
            history: historyStore,
            ratePlanTimelines: timelineStore
        )

        await coordinator.refreshAll(trigger: .userGesture)
        guard case .ready(let initialReport) = coordinator.savings else {
            Issue.record("Expected ready savings after initial today merge, got \(coordinator.savings)")
            return
        }

        api.nextDay = Self.makeDay(
            dayStart: dayStart, timeZone: zone,
            solarSlotWh: 2_000, loadSlotWh: 2_000, gridSlotWh: 0, filledSlots: 24
        )
        api.nextStatus = .changed
        api.nextEtag = "etag-s2"
        clock.advance(minutes: 10)
        await coordinator.refreshAll(trigger: .userGesture)
        guard case .ready(let updatedReport) = coordinator.savings else {
            Issue.record("Expected ready savings after updated today merge, got \(coordinator.savings)")
            return
        }
        #expect(updatedReport != initialReport)

        coordinator.selectSite("other-site")
        #expect(coordinator.savings == .notReady(.noTimeline))
    }

    private static func midnight(for date: Date, timeZone: TimeZone) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.startOfDay(for: date)
    }

    private static func makeDay(
        dayStart: Date,
        timeZone: TimeZone,
        solarSlotWh: Double,
        loadSlotWh: Double = 200,
        gridSlotWh: Double = 0,
        filledSlots: Int
    ) -> SiteDayRecord {
        var solarWh = [Double?](repeating: nil, count: 288)
        var loadWh = [Double?](repeating: nil, count: 288)
        var gridWh = [Double?](repeating: nil, count: 288)
        for index in 0 ..< filledSlots {
            solarWh[index] = solarSlotWh
            loadWh[index] = loadSlotWh
            gridWh[index] = gridSlotWh
        }
        return SiteDayRecord(
            day: SiteTimeZone(timeZone).localDayString(for: dayStart),
            dayStart: dayStart,
            status: .open,
            final: false,
            fetchedAt: dayStart.addingTimeInterval(Double(filledSlots) * 300),
            totals: DayEnergyTotals(
                solarWh: Double(filledSlots) * solarSlotWh,
                loadWh: Double(filledSlots) * loadSlotWh,
                importWh: max(0, gridSlotWh) * Double(filledSlots),
                exportWh: max(0, -gridSlotWh) * Double(filledSlots),
                chargeWh: 0,
                dischargeWh: 0
            ),
            solarWh: solarWh,
            loadWh: loadWh,
            gridWh: gridWh
        )
    }
}

@MainActor
private class ProjectionAPISpy: MobileDashboardDataAPI {
    var nextDay: SiteDayRecord
    var nextTimeZone: TimeZone
    var nextStatus: MobileLiveResponse.HistoryRefreshStatus = .current
    var nextEtag: String
    var nextUnchanged = false
    var nextSoc: Double = 60
    private(set) var todayRequests: [SiteTodayRefreshRequest] = []
    private(set) var billSiteIDs: [String] = []

    init(day: SiteDayRecord, timeZone: TimeZone = .gmt, etag: String) {
        nextDay = day
        nextTimeZone = timeZone
        nextEtag = etag
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        MobileLivePowerResponse(
            version: 1,
            siteID: siteID,
            live: .init(solarPower: 1_000, loadPower: 500, batteryPower: -500, gridPower: 0),
            stateOfCharge: nextSoc,
            sources: .init(liveStatusAt: Date(), stateOfChargeAt: Date())
        )
    }

    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse {
        todayRequests.append(request)
        return SiteTodayRefreshResponse(
            timeZone: nextTimeZone,
            status: nextStatus,
            unchanged: nextUnchanged,
            day: nextUnchanged ? nil : nextDay,
            etag: nextEtag
        )
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        billSiteIDs.append(siteID)
        return try MobileContractDecoder.make().decode(
            MobileBillResponse.self,
            from: Data(#"""
            {"version":1,
             "site":{"id":"\#(siteID)","name":"Home","timezone":"UTC"},
             "currentBill":{"estimatedCost":42,"currency":"USD",
                            "cycleStart":"2026-09-01T00:00:00Z","cycleEnd":"2026-10-01T00:00:00Z",
                            "periods":[]},
             "sources":{"calculatedAt":"2026-09-23T12:00:00Z","energyDataThrough":null}}
            """#.utf8)
        )
    }
}

@MainActor
private final class UnchangedTariffProjectionSpy: ProjectionAPISpy, MobileTariffDataAPI {
    func fetchTariffTimeline(siteID _: String) async throws -> SiteTariffsTimelineResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func fetchTariffTimeline(siteID _: String, knownETag _: String?) async throws -> TimelineFetch {
        .unchanged
    }

    func refreshTariffsFromTesla(siteID _: String) async throws -> SiteTariffsTimelineResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func createTariffPeriod(
        siteID _: String, body _: TariffPlanWriteRequest
    ) async throws -> SiteTariffsTimelineResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func updateTariffPeriod(
        siteID _: String, periodID _: Int, body _: TariffPlanPatchRequest
    ) async throws -> SiteTariffsTimelineResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func deleteTariffPeriod(siteID _: String, periodID _: Int) async throws -> SiteTariffsTimelineResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func retryTariffReattribution(siteID _: String) async throws -> SiteTariffsTimelineResponse {
        throw PWUsageAPIError.invalidResponse
    }
}
