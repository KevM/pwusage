import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Dashboard coordinator today's readings", .serialized)
struct DashboardCoordinatorDayFlowsTests {
    /// 2027-01-15T08:00:00Z, the spy's clock.
    nonisolated private static let now = Date(timeIntervalSince1970: 1_800_000_000)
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
            coordinator = DashboardCoordinator(
                siteID: siteID, api: api, accountScopeID: "account",
                now: { DashboardCoordinatorDayFlowsTests.now }, timerInterval: nil, history: history
            )
        }

        deinit { try? FileManager.default.removeItem(at: folder) }
    }

    private static func day(_ day: String, start: Date, solar: Double = 1) -> MobileSolarHistoryDay {
        let series = [Double?](repeating: solar, count: 288)
        return MobileSolarHistoryDay(
            day: day, dayStart: start, status: .complete, fetchedAt: start,
            solarWh: series,
            loadWh: series, gridWh: series, batteryWh: series, batterySoc: series
        )
    }

    private static func fill(_ days: [MobileSolarHistoryDay]) -> MobileSolarHistoryFill {
        MobileSolarHistoryFill(timeZone: .gmt, status: .complete, historyStart: "2027-01-01", days: days)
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
        fixture.api.historyResponse = .enabled(
            timeZone: .gmt, days: [Self.day("2027-01-15", start: Self.midnight, solar: 7)], nextFrom: nil
        )

        await fixture.coordinator.billOutlookAppeared()

        try await eventually { fixture.coordinator.todayFlowDay?.solarWh.first == 7 }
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
}
