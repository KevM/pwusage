import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Site deep history with year files")
struct SiteDeepHistoryYearFileTests {
    let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")
    private let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    /// 2026-11-02 12:00 in Chicago (CST). The phone syncs back to 2025-11-02.
    private let now = Date(timeIntervalSince1970: 1_793_642_400)
    private let zone = TimeZone(identifier: "America/Chicago") ?? .gmt

    private var deepStore: SiteDeepHistoryStore { SiteDeepHistoryStore(directory: directory) }

    private func make(_ environment: FakeDeepHistoryEnvironment) -> SiteDeepHistory {
        let fixed = now
        return SiteDeepHistory(environment: environment, store: deepStore, now: { fixed })
    }

    /// Every date of 2025 through November 1, less `except`.
    private func covered2025(except: Set<String> = []) -> SiteDayYearCoverage {
        let days = (0 ..< 305).compactMap { SiteLocalDays.adding($0, to: "2025-01-01", timeZone: zone) }
        return SiteDayYearCoverage(historyStart: "2025-06-01", days: [2025: Set(days).subtracting(except)])
    }

    @Test("Walks covered years without asking the server to fill, and stops at the manifest's history start")
    func skipsCoveredSlices() async throws {
        let environment = FakeDeepHistoryEnvironment()
        environment.coverage = covered2025()
        let outcome = await make(environment).run(scope: scope)
        #expect(outcome == .finished(.reachedHistoryStart))
        #expect(environment.requests.isEmpty)
        #expect(environment.coverageRequests == 1)
        let progress = try #require(try await deepStore.progress(scope: scope))
        #expect(progress.oldestChecked == "2025-06-01")
        #expect(progress.historyStart == "2025-06-01")
        #expect(progress.daysLoaded == 154)
    }

    @Test("Fills only the slice holding a date the year file lacks")
    func fillsGaps() async throws {
        let environment = FakeDeepHistoryEnvironment()
        environment.historyStart = "2025-06-01"
        environment.coverage = covered2025(except: ["2025-08-15"])
        let outcome = await make(environment).run(scope: scope)
        #expect(outcome == .finished(.reachedHistoryStart))
        #expect(environment.requests.map(\.from) == ["2025-07-05"])
        #expect(environment.requests.map(\.days) == [60])
    }

    @Test("Without year files every slice is filled as before")
    func fallsBackWithoutCoverage() async {
        let environment = FakeDeepHistoryEnvironment()
        environment.historyStart = "2025-06-01"
        _ = await make(environment).run(scope: scope)
        #expect(environment.requests.count == 3)
    }
}
