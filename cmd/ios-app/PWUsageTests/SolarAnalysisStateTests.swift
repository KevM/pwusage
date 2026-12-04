import Combine
import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Server solar analysis")
struct SolarAnalysisStateTests {
    @Test func restoresLastSnapshotOfflineOnlyForTheSameAccountAndSite() async throws {
        let api = AnalysisDashboardAPI()
        let store = makeStore()
        let original = coordinator(api, store: store)
        await original.refreshSolarAnalysis()
        let timestamp = try #require(original.solarAnalysis.snapshot?.computedAt)

        api.offline = true
        let restored = coordinator(api, store: store)
        await restored.refreshSolarAnalysis()
        #expect(restored.solarAnalysis.snapshot?.computedAt == timestamp)
        #expect(coordinator(api, account: "another-account", store: store).solarAnalysis.snapshot == nil)
        restored.selectSite("second")
        #expect(restored.solarAnalysis.snapshot == nil)
        restored.selectSite("first")
        #expect(restored.solarAnalysis.snapshot?.computedAt == timestamp)
    }

    @Test func lateResponseCannotReplaceAnotherSitesStateOrSurviveSignOut() async throws {
        let api = AnalysisDashboardAPI()
        api.holdRequests = true
        let subject = coordinator(api, store: makeStore())
        let first = Task { await subject.refreshSolarAnalysis() }
        try await eventually { api.pending != nil }
        subject.selectSite("second")
        api.completeRequest()
        await first.value
        #expect(subject.solarAnalysis.snapshot == nil)

        let second = Task { await subject.refreshSolarAnalysis() }
        try await eventually { api.pending != nil }
        subject.authenticationInvalidated()
        api.completeRequest()
        await second.value
        #expect(subject.solarAnalysis.snapshot == nil)
    }

    @Test func pendingAnalysisAndAnalysisRefreshDoNotRequestHistory() async {
        let api = AnalysisDashboardAPI()
        api.returnsPending = true
        let subject = coordinator(api, store: makeStore())
        await subject.refreshSolarAnalysis()
        #expect(subject.solarAnalysis == .pending)
        #expect(api.analysisRequests == ["first"])
        #expect(api.historyRequests == 0)
    }

    @Test func presentsBillSavingsOnlyForTheBillCycleInTheSnapshot() async throws {
        let api = AnalysisDashboardAPI()
        let subject = coordinator(api, store: makeStore())
        await subject.refreshSolarAnalysis()
        let cycleStart = try #require(subject.solarAnalysis.snapshot?.savings?.cycleStart)
        let cycleEnd = try #require(subject.solarAnalysis.snapshot?.savings?.cycleEnd)
        let cycle = SavingsCycle(start: cycleStart, end: cycleEnd)
        #expect(subject.presentedSavings(forCycle: cycle).cycle?.daysWithData == 4)
        let changedEnd = SavingsCycle(start: cycleStart, end: cycleEnd.addingTimeInterval(86_400))
        #expect(subject.presentedSavings(forCycle: changedEnd) == .notReady(.serverPending))
        #expect(subject.presentedSavings().cycle?.daysWithData == 4)
    }

    @Test func dayScreenCatchesUpToTheBillWithoutLoadingOlderDays() async {
        let api = AnalysisDashboardAPI()
        let dayStart = Date(timeIntervalSince1970: 1_796_342_400)
        let now = dayStart.addingTimeInterval(3_600)
        let subject = DashboardCoordinator(siteID: "first", api: api, accountScopeID: "today", now: { now })
        let stale = day(start: dayStart, slots: 2, watts: 1)
        let fresh = day(start: dayStart, slots: 12, watts: 7)
        subject.today.response = SiteTodayState(
            timeZone: .gmt, localDate: stale.day, status: .current, day: stale, etag: "old", checkedAt: now
        )
        subject.bill.response = MobileBillResponse(
            version: 1, site: .init(id: "first", name: "Home", timezone: "UTC"),
            currentBill: .init(
                estimatedCost: 1, currency: "USD", cycleStart: dayStart, cycleEnd: .distantFuture, periods: []
            ),
            loadTiming: nil, tariffReattribution: nil,
            sources: .init(calculatedAt: now, energyDataThrough: now.addingTimeInterval(-300))
        )
        api.todayResponse = .init(timeZone: .gmt, status: .changed, day: fresh, etag: "new")

        await subject.dayScreenAppeared()

        #expect(subject.todayFlowDay?.solarWh.last(where: { $0 != nil }) == 7)
        #expect(api.todayRequests.map(\.mode) == [.checkOnly])
        #expect(api.historyRequests == 0)
    }

    private func day(start: Date, slots: Int, watts: Double) -> SiteDayRecord {
        let series = [Double?](repeating: watts, count: slots) + [Double?](repeating: nil, count: 288 - slots)
        return SiteDayRecord(
            day: "2026-12-04", dayStart: start, status: .open, fetchedAt: start,
            solarWh: series, loadWh: series, gridWh: series, batteryWh: series, batterySoc: series
        )
    }

    @Test func accessDeniedDiscardsThePreviouslyCachedSnapshot() async {
        let api = AnalysisDashboardAPI()
        let store = makeStore()
        let subject = coordinator(api, store: store)
        await subject.refreshSolarAnalysis()
        api.denied = true
        await subject.refreshSolarAnalysis()
        #expect(subject.solarAnalysis == .failed)
        #expect(coordinator(api, store: store).solarAnalysis.snapshot == nil)
    }

    @Test func verifyingTheSessionLoadsAnalysisWithoutWaitingForTheNextPoll() async throws {
        let api = AnalysisDashboardAPI()
        let subject = coordinator(api, store: makeStore())
        subject.restoreLaunchCache(nil, sessionVerified: false)
        subject.scenePhaseChanged(isActive: true)
        await subject.refreshSolarAnalysis()
        #expect(api.analysisRequests.isEmpty)

        subject.authenticationRestored()
        try await eventually { subject.solarAnalysis.snapshot != nil }
        #expect(api.analysisRequests == ["first"])
    }

    @Test func markingFindingsSeenNotifiesObservers() async {
        let api = AnalysisDashboardAPI()
        api.includesHealth = true
        let subject = coordinator(api, store: makeStore())
        await subject.refreshSolarAnalysis()
        #expect(subject.solarAnalysis.snapshot?.solarHealth?.report != nil)
        var changes = 0
        let observation = subject.objectWillChange.sink { changes += 1 }
        defer { observation.cancel() }
        subject.markSolarAnalysisFindingsSeen()
        #expect(changes == 1)
    }

    private func makeStore() -> SolarAnalysisStore {
        SolarAnalysisStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    }

    private func coordinator(
        _ api: AnalysisDashboardAPI, account: String = "account", store: SolarAnalysisStore
    ) -> DashboardCoordinator {
        let result = DashboardCoordinator(siteID: "first", api: api, accountScopeID: account, timerInterval: nil)
        result.solarAnalysisStore = store
        result.restoreSolarAnalysis()
        return result
    }
}

@MainActor
private final class AnalysisDashboardAPI: MobileDashboardDataAPI, SolarAnalysisAPI, SiteDaysAPI {
    var offline = false
    var denied = false
    var returnsPending = false
    var includesHealth = false
    var holdRequests = false
    var pending: CheckedContinuation<Void, Never>?
    var analysisRequests: [String] = []
    var historyRequests = 0
    var todayRequests: [SiteTodayRefreshRequest] = []
    var todayResponse: SiteTodayRefreshResponse?

    func completeRequest() {
        pending?.resume()
        pending = nil
    }

    func fetchSolarAnalysis(siteID: String) async throws -> SolarAnalysisSnapshot? {
        analysisRequests.append(siteID)
        if holdRequests { await withCheckedContinuation { pending = $0 } }
        if offline { throw URLError(.notConnectedToInternet) }
        if denied { throw PWUsageAPIError.signInRequired }
        if returnsPending { return nil }
        let figures = #"""
        {"costs":{"recorded":10,"batteryFixed":15,"solarAlone":20,"noSolar":25,
                  "solarAloneActual":20,"noSolarActual":25},
         "daysWithData":4,"daysInPeriod":4,"coverageGaps":[],"estimatedDays":0}
        """#
        let health = includesHealth ? #"""
        "solarHealth":{"report":{"source":"detected","allFindings":[],"dailyRatios":[],
          "shading":{"entries":[]},"dirtLevel":{"isActive":false},
          "changeOverTime":{"years":[],"months":[],"hasEnoughHistoryForTrend":false}}},
        """# : ""
        let body = """
        {"snapshot":{\(health)"currency":"USD","computedAt":"2026-12-04T11:23:01.464Z",
          "savings":{"cycle":\(figures),"cycleStart":1796083200,"cycleEnd":1798761600,
            "year":\(figures),"lifetime":\(figures)}}}
        """
        return try SolarAnalysisSnapshot.decoder().decode(SolarAnalysisResponse.self, from: Data(body.utf8)).snapshot
    }

    func fetchSiteDays(siteID: String, from: String, changedSince: Date?) async throws -> SiteDaysResponse {
        historyRequests += 1
        throw URLError(.resourceUnavailable)
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        throw URLError(.resourceUnavailable)
    }

    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse {
        todayRequests.append(request)
        if let todayResponse { return todayResponse }
        throw URLError(.resourceUnavailable)
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        throw URLError(.resourceUnavailable)
    }
}
