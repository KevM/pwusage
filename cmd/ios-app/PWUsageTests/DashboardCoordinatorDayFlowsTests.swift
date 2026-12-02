import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Dashboard coordinator today's readings", .serialized)
struct DashboardCoordinatorDayFlowsTests {
    nonisolated private static let midnight = Date(timeIntervalSince1970: 1_799_971_200)

    @MainActor
    private final class Fixture {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("day-flows-\(UUID().uuidString)")
        let history: SolarHistoryStore
        let api = AutomaticForecastAPISpy()
        let coordinator: DashboardCoordinator

        init(siteID: String = "site-a") {
            history = SolarHistoryStore(directory: folder)
            let clock = api.clock
            coordinator = DashboardCoordinator(
                siteID: siteID, api: api, accountScopeID: "account",
                now: { clock.now() }, timerInterval: nil, history: history
            )
        }

        deinit { try? FileManager.default.removeItem(at: folder) }
    }

    private static func day(_ day: String, start: Date, solar: Double = 1) -> SiteDayRecord {
        let series = [Double?](repeating: solar, count: 288)
        return SiteDayRecord(
            day: day, dayStart: start, status: .complete, fetchedAt: start,
            solarWh: series,
            loadWh: series, gridWh: series, batteryWh: series, batterySoc: series
        )
    }

    private static func fill(_ days: [SiteDayRecord]) -> SiteDaysFill {
        SiteDaysFill(timeZone: .gmt, status: .complete, historyStart: "2027-01-01", days: days)
    }

    private static func bill(siteID: String) throws -> MobileBillResponse {
        let json = #"{"version":1,"site":{"id":"\#(siteID)","name":"Home","timezone":"UTC"},"#
            + #""currentBill":{"estimatedCost":1,"currency":"USD","cycleStart":"2027-01-01T00:00:00Z","#
            + #""cycleEnd":"2027-02-01T00:00:00Z","periods":[]},"#
            + #""sources":{"calculatedAt":"2027-01-15T08:00:00Z","energyDataThrough":"2027-01-15T07:55:00Z"}}"#
        return try MobileContractDecoder.make().decode(MobileBillResponse.self, from: Data(json.utf8))
    }

    @Test("Publishes today's stored day")
    func publishesToday() async throws {
        let fixture = Fixture()
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")
        try await fixture.history.merge(
            Self.fill([Self.day("2027-01-15", start: Self.midnight)]), scope: scope
        )
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")

        await fixture.coordinator.refreshTodayFlowDay()

        #expect(fixture.coordinator.todayFlowDay?.day == "2027-01-15")
    }

    @Test("Publishes nothing without a stored day or a site time zone")
    func publishesNothing() async throws {
        let fixture = Fixture()
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")
        await fixture.coordinator.refreshTodayFlowDay()
        #expect(fixture.coordinator.todayFlowDay == nil)

        let noZone = Fixture()
        try await noZone.history.merge(
            Self.fill([Self.day("2027-01-15", start: Self.midnight)]), scope: scope
        )
        await noZone.coordinator.refreshTodayFlowDay()
        #expect(noZone.coordinator.todayFlowDay == nil, "Without a site time zone today is unknown")
    }

    @Test("A site change clears today's readings before the new site's read")
    func siteChangeClears() async throws {
        let fixture = Fixture()
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")
        try await fixture.history.merge(
            Self.fill([Self.day("2027-01-15", start: Self.midnight)]), scope: scope
        )
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")
        await fixture.coordinator.refreshTodayFlowDay()
        #expect(fixture.coordinator.todayFlowDay != nil)

        fixture.coordinator.selectSite("site-b")

        #expect(fixture.coordinator.todayFlowDay == nil)
    }

    @Test("A flow sync publishes the newly synced slots")
    func syncRefreshesToday() async throws {
        let fixture = Fixture()
        fixture.api.historyResponse = SiteDaysResponse(
            timeZone: .gmt, days: [Self.day("2027-01-15", start: Self.midnight, solar: 7)], nextFrom: nil
        )

        await fixture.coordinator.billOutlookAppeared()

        try await eventually { fixture.coordinator.todayFlowDay?.solarWh.first == 7 }
    }

    @Test("Loads today directly when the history store is empty")
    func loadsTodayWithoutWaitingForHistorySync() async throws {
        let fixture = Fixture()
        fixture.api.historyResponse = SiteDaysResponse(
            timeZone: .gmt, days: [Self.day("2027-01-15", start: Self.midnight, solar: 7)]
        )
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")

        await fixture.coordinator.refreshTodayFlowDay()

        #expect(fixture.coordinator.todayFlowDay?.solarWh.first == 7)
    }

    @Test("Opening the day screen reads the store")
    func dayScreenAppearedReads() async throws {
        let fixture = Fixture()
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")
        try await fixture.history.merge(
            Self.fill([Self.day("2027-01-15", start: Self.midnight)]), scope: scope
        )
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")

        await fixture.coordinator.dayScreenAppeared()

        #expect(fixture.coordinator.todayFlowDay?.day == "2027-01-15")
    }

    @Test("After site-local midnight the published day reads as stale until refreshed")
    func midnightRollover() async throws {
        let fixture = Fixture()
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")
        let nextMidnight = Self.midnight.addingTimeInterval(86400)
        try await fixture.history.merge(
            Self.fill([
                Self.day("2027-01-15", start: Self.midnight),
                Self.day("2027-01-16", start: nextMidnight, solar: 3)
            ]),
            scope: scope
        )
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")
        await fixture.coordinator.refreshTodayFlowDay()
        #expect(!fixture.coordinator.todayFlowDayIsFromEarlierDay)

        fixture.api.clock.set(nextMidnight.addingTimeInterval(300))

        #expect(fixture.coordinator.todayFlowDayIsFromEarlierDay)
        await fixture.coordinator.refreshTodayFlowDay()
        #expect(fixture.coordinator.todayFlowDay?.day == "2027-01-16")
        #expect(!fixture.coordinator.todayFlowDayIsFromEarlierDay)
    }

    @Test("Restoring the dashboard cache publishes today's stored day without the network")
    func cacheRestoreReads() async throws {
        let fixture = Fixture()
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")
        try await fixture.history.merge(
            Self.fill([Self.day("2027-01-15", start: Self.midnight)]), scope: scope
        )
        let siteStore = SiteStore(fileURL: fixture.folder.appendingPathComponent("site-store.json"))
        siteStore.storeSites([MobileSite(id: "site-a", name: "Home", utility: "Utility")])
        try siteStore.storeBill(Self.bill(siteID: "site-a"), at: Self.midnight)

        fixture.coordinator.restoreLaunchCache(siteStore, sessionVerified: false)

        try await eventually { fixture.coordinator.todayFlowDay?.day == "2027-01-15" }
    }

    @Test("Today's rate bands come from the rate plan, recomputed when the plan arrives")
    func rateBands() async throws {
        let fixture = Fixture()
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")
        try await fixture.history.merge(
            Self.fill([Self.day("2027-01-15", start: Self.midnight)]), scope: scope
        )
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")
        await fixture.coordinator.refreshTodayFlowDay()
        #expect(fixture.coordinator.todayRateBands.isEmpty, "No rate plan yet")

        fixture.coordinator.savingsTimeline = try MobileContractDecoder.make().decode(
            SiteTariffsTimelineResponse.self, from: Data(TariffTimelineFixture.json.utf8)
        )

        let bands = fixture.coordinator.todayRateBands
        #expect(bands.contains { $0.period == .onPeak })
        #expect(bands.first?.start == Self.midnight)
        #expect(bands.last?.end == Self.midnight.addingTimeInterval(86400))
    }

    @Test("Merging today alone does not suppress billing-cycle flow backfill")
    func mergingTodayPreservesCycleBackfill() async throws {
        let fixture = Fixture()
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")
        let todayDay = Self.day("2027-01-15", start: Self.midnight, solar: 2)
        let earlierStart = Self.midnight.addingTimeInterval(-86400)
        let earlierDay = Self.day("2027-01-14", start: earlierStart, solar: 5)
        try await fixture.history.merge(day: todayDay, timeZone: .gmt, scope: scope)
        fixture.api.historyResponse = SiteDaysResponse(
            timeZone: .gmt, days: [earlierDay, todayDay], nextFrom: nil
        )
        let billResponse = try Self.bill(siteID: "site-a")
        fixture.api.clock.set(Self.midnight.addingTimeInterval(8 * 3600))

        await fixture.coordinator.syncSavingsFlows(for: billResponse, generation: fixture.coordinator.siteGeneration)
        let syncTask = try #require(fixture.coordinator.flowSyncTask)
        await syncTask.value

        let days = try await fixture.history.flowDays(
            scope: scope, from: billResponse.currentBill.cycleStart, to: billResponse.currentBill.cycleEnd
        )
        #expect(days?.contains(where: { $0.day == "2027-01-14" }) == true)
    }
}
