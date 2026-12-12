import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension DashboardCoordinatorTests {
    @Test("An import still pending gets bounded read-only follow-ups")
    func pendingHistoryGetsBoundedFollowUps() async throws {
        let api = HistoryDashboardAPISpy(status: .pending)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.pendingHistoryCheckDelays = [.milliseconds(1), .milliseconds(1)]
        coordinator.scenePhaseChanged(isActive: true)

        try await eventually { coordinator.refreshSettled }

        #expect(api.powerRequests == 1)
        #expect(coordinator.power.response?.sources.liveStatusAt != nil)
        #expect(api.base.todayRequests.map(\.mode) == [.automatic, .checkOnly, .checkOnly])
        #expect(coordinator.today.response?.status == .pending)
        #expect(api.base.billSiteIDs.count == 1)
    }

    @Test("Follow-ups stop once the import is no longer pending")
    func pendingHistoryStopsWhenSettled() async throws {
        let api = HistoryDashboardAPISpy(status: .pending)
        api.followUpStatuses = [.pending, .current]
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.pendingHistoryCheckDelays = [.milliseconds(1), .milliseconds(1), .milliseconds(1)]
        coordinator.scenePhaseChanged(isActive: true)

        try await eventually { coordinator.refreshSettled }

        #expect(api.base.todayRequests.map(\.mode) == [.automatic, .checkOnly, .checkOnly])
        #expect(coordinator.today.response?.status == .current)
    }

    @Test("A summary left pending is rechecked on the short cadence")
    func pendingHistoryUsesShortCadence() async throws {
        let clock = DashboardTestClock()
        let api = HistoryDashboardAPISpy(status: .pending)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.pendingHistoryCheckDelays = []
        coordinator.scenePhaseChanged(isActive: true)
        try await eventually { coordinator.refreshSettled }
        #expect(api.base.todayRequests.map(\.mode) == [.automatic])

        clock.advance(minutes: 6)
        api.status = .current
        await coordinator.refreshDue()
        #expect(api.base.todayRequests.map(\.mode) == [.automatic, .automatic])

        clock.advance(minutes: 6)
        await coordinator.refreshDue()
        #expect(api.base.todayRequests.map(\.mode) == [.automatic, .automatic])
    }

    @Test("The pending check preserves the summary on transient failure and respects sign-in")
    func pendingCheckFailurePreservesSummaryAndAuthorization() async throws {
        let api = HistoryDashboardAPISpy(status: .pending)
        api.followUpError = .recoverableServerError(statusCode: 503)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.pendingHistoryCheckDelays = [.milliseconds(1), .milliseconds(1)]
        coordinator.scenePhaseChanged(isActive: true)
        try await eventually { coordinator.refreshSettled }

        #expect(!coordinator.today.isUnavailable)
        #expect(coordinator.today.response?.status == .pending)

        api.followUpError = .signInRequired
        await coordinator.refreshAll(trigger: .userGesture)

        #expect(coordinator.requiresSignIn)
        #expect(coordinator.today.response == nil)
    }

    @Test("A foreground recovery fetches one bill when the summary imported new history")
    func foregroundRecoveryRecalculatesTheBill() async throws {
        let clock = DashboardTestClock()
        let api = HistoryDashboardAPISpy(status: .awaitingData)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock)
        coordinator.scenePhaseChanged(isActive: true)
        try await eventually { coordinator.refreshSettled }
        #expect(api.base.billSiteIDs.count == 1)

        coordinator.scenePhaseChanged(isActive: false)
        clock.advance(minutes: 6)
        api.status = .changed
        coordinator.scenePhaseChanged(isActive: true)
        try await eventually { coordinator.refreshSettled }

        #expect(api.base.todayRequests.map(\.mode) == [.automatic, .automatic])
        #expect(api.base.billSiteIDs.count == 2)
    }

    @Test("A pull shares an overlapping summary when it just imported history")
    func pullSharesAnOverlappingSuccessfulImport() async throws {
        let api = HistoryDashboardAPISpy(status: .changed)
        api.base.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await api.base.waitUntilTodayRequestStarts()

        let pull = Task { await coordinator.refreshAll(trigger: .userGesture) }
        try await eventually { coordinator.manualRefreshCount == 1 }
        api.base.resumeTodayRequests()
        await pull.value

        #expect(api.base.todayRequests.map(\.mode) == [.automatic])
        #expect(api.base.billSiteIDs.count == 1)
    }

    @Test("Changed history invalidates a bill that began before the import")
    func changedHistoryRecalculatesAnInFlightBill() async throws {
        let api = HistoryDashboardAPISpy(status: .changed)
        api.base.holdBill = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let existingBill = Task { await coordinator.refreshBill(trigger: .screenAppearance) }
        await api.base.waitUntilBillRequestStarts()

        let pull = Task { await coordinator.refreshAll(trigger: .userGesture) }
        try await eventually { coordinator.today.response != nil }
        api.base.resumeBillRequests()
        await existingBill.value
        await pull.value

        #expect(api.base.billSiteIDs.count == 2)
    }

    @Test("A Bill pull skips recalculation if its early bill used unchanged history")
    func unchangedHistoryKeepsEarlyBill() async throws {
        let api = HistoryDashboardAPISpy(status: .current)
        api.base.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let pull = Task { await coordinator.billOutlookRefreshed() }
        await api.base.waitUntilTodayRequestStarts()
        try await eventually { coordinator.bill.response != nil }

        api.base.resumeRequests()
        await pull.value

        #expect(api.base.billSiteIDs.count == 1)
        #expect(api.base.todayRequests.map(\.mode) == [.force])
    }

    @Test("A screen opened at sign-in waits for today and prices the bill once from current history")
    func freshSignInScreenBillWaitsForToday() async throws {
        let staleThrough = Date(timeIntervalSince1970: 1_700_006_400)
        let freshThrough = staleThrough.addingTimeInterval(15 * 3_600)
        let api = HistoryDashboardAPISpy(status: .current)
        api.todayEnergyDataThrough = freshThrough
        api.billEnergyDataThrough = staleThrough
        api.base.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await api.base.waitUntilTodayRequestStarts()

        // Smart Shift appears before today finishes. Pricing the bill now would only price the
        // stale history and have the refresh price it again, so the screen waits for today.
        let screen = Task { await coordinator.refreshBill(trigger: .screenAppearance) }
        try await staysTrue { api.base.billSiteIDs.isEmpty }

        api.billEnergyDataThrough = freshThrough
        api.base.resumeTodayRequests()
        await screen.value
        try await eventually { coordinator.refreshSettled }

        #expect(api.base.billSiteIDs.count == 1)
        #expect(coordinator.bill.response?.sources.energyDataThrough == freshThrough)
    }
}

@MainActor
private final class HistoryDashboardAPISpy: MobileDashboardDataAPI,
    MobileConditionalDashboardDataAPI {
    let base = DashboardAPISpy()
    var status: MobileHistoryRefreshStatus
    var followUpError: PWUsageAPIError?
    var followUpStatuses: [MobileHistoryRefreshStatus] = []
    var todayEnergyDataThrough: Date?
    var billEnergyDataThrough: Date?
    private let power = FastDashboardAPISpy(now: Date.init)
    var powerRequests: Int { power.powerSiteIDs.count }

    init(status: MobileHistoryRefreshStatus) {
        self.status = status
    }

    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse {
        let isCheckOnly = request.mode == .checkOnly
        if isCheckOnly, let followUpError { throw followUpError }
        let baseResponse = try await base.refreshToday(siteID: siteID, request: request)
        let followUpStatus = isCheckOnly && !followUpStatuses.isEmpty ? followUpStatuses.removeFirst() : nil
        let effectiveStatus = followUpStatus ?? status
        let day = todayEnergyDataThrough.map { Self.makeDay(through: $0) } ?? baseResponse.day
        return SiteTodayRefreshResponse(
            timeZone: baseResponse.timeZone,
            status: effectiveStatus,
            unchanged: false,
            day: day,
            etag: baseResponse.etag
        )
    }

    private static func makeDay(through: Date) -> SiteDayRecord {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
        let dayStart = calendar.startOfDay(for: through)
        let slotIndex = min(287, max(0, Int(through.timeIntervalSince(dayStart) / 300) - 1))
        var solarWh = [Double?](repeating: nil, count: 288)
        var loadWh = [Double?](repeating: nil, count: 288)
        solarWh[slotIndex] = 200
        loadWh[slotIndex] = 100
        return SiteDayRecord(
            day: SiteTimeZone(calendar.timeZone).localDayString(for: through),
            dayStart: dayStart,
            status: .open,
            final: false,
            fetchedAt: through,
            totals: DayEnergyTotals(
                solarWh: 2_000,
                loadWh: 1_000,
                importWh: 3_000,
                exportWh: 0,
                chargeWh: 0,
                dischargeWh: 4_000
            ),
            solarWh: solarWh,
            loadWh: loadWh
        )
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        try await power.fetchLivePower(siteID: siteID)
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        let response = try await base.fetchBill(siteID: siteID)
        guard let billEnergyDataThrough else { return response }
        return MobileBillResponse(
            version: response.version, site: response.site, currentBill: response.currentBill,
            loadTiming: response.loadTiming, tariffReattribution: response.tariffReattribution,
            sources: .init(calculatedAt: response.sources.calculatedAt, energyDataThrough: billEnergyDataThrough),
            outlook: response.outlook, revision: response.revision
        )
    }

    func fetchBill(siteID: String, reusing cached: MobileBillResponse?) async throws -> MobileBillResponse {
        try await fetchBill(siteID: siteID)
    }
}
