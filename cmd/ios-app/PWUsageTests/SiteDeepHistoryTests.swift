import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Site deep history")
struct SiteDeepHistoryTests {
    let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")
    private let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    /// 2026-11-02 12:00 in Chicago (CST). The phone syncs back to 2025-11-02.
    private let now = Date(timeIntervalSince1970: 1_793_642_400)

    private var deepStore: SiteDeepHistoryStore { SiteDeepHistoryStore(directory: directory) }

    private func make(_ environment: FakeDeepHistoryEnvironment, clock: Date? = nil) -> SiteDeepHistory {
        let fixed = clock ?? now
        return SiteDeepHistory(environment: environment, store: deepStore, now: { fixed })
    }

    private func limited(_ limit: Int) -> FakeDeepHistoryEnvironment {
        let environment = FakeDeepHistoryEnvironment()
        environment.limit = limit
        return environment
    }

    @Test func walksBelowTheSyncedYearToTheHistoryStartAndStoresEverySlice() async throws {
        let environment = FakeDeepHistoryEnvironment()
        environment.historyStart = "2025-06-01"
        let outcome = await make(environment).run(scope: scope)
        #expect(outcome == .finished(.reachedHistoryStart))
        #expect(environment.requests.first?.from == "2025-09-03")
        #expect(environment.requests.first?.days == 60)
        #expect(environment.requests.last?.from == "2025-06-01")
        #expect(environment.requests.count == 3)
        let days = environment.stored.flatMap(\.self).sorted()
        #expect(days.first == "2025-06-01")
        #expect(days.last == "2025-11-01")
        #expect(days.count == 154)
        let progress = try #require(try await deepStore.progress(scope: scope))
        #expect(progress.phase == .finished(.reachedHistoryStart))
        #expect(progress.oldestChecked == "2025-06-01")
        #expect(progress.daysLoaded == 154)
    }

    @Test func startsBelowTheYearTheServerOnboardsWhenItIsStillOnboarding() async throws {
        let environment = limited(1)
        environment.server = try FakeDeepHistoryEnvironment.server(oldestChecked: "2026-09-01", historyStart: nil)
        _ = await make(environment).run(scope: scope)
        #expect(environment.requests.map(\.from) == ["2025-09-03"])
    }

    /// The server's days beyond the year are not on this phone: the walk must bring them down.
    @Test func startsBelowTheSyncedYearEvenWhenTheServerCheckedFurther() async throws {
        let environment = limited(1)
        environment.server = try FakeDeepHistoryEnvironment.server(
            oldestChecked: "2025-08-01", historyStart: "2024-01-01")
        _ = await make(environment).run(scope: scope)
        #expect(environment.requests.map(\.from) == ["2025-09-03"])
    }

    @Test func historyThatStartsInsideTheYearFinishesWithoutAsking() async throws {
        let environment = FakeDeepHistoryEnvironment()
        environment.server = try FakeDeepHistoryEnvironment.server(
            oldestChecked: "2026-03-01", historyStart: "2026-03-01")
        #expect(await make(environment).run(scope: scope) == .finished(.reachedHistoryStart))
        #expect(environment.requests.isEmpty)
    }

    @Test func resumesFromTheSavedCursor() async {
        _ = await make(limited(2)).run(scope: scope)
        let second = limited(1)
        _ = await make(second).run(scope: scope)
        #expect(second.requests.map(\.from) == ["2025-05-06"])
    }

    @Test func aPartialSliceShrinksToThreeDaysThenRampsUpOnConsecutiveCompletes() async {
        let environment = limited(6)
        environment.answers = [
            .fill(.partial),
            .fill(.complete),
            .fill(.complete),
            .fill(.complete),
            .fill(.complete),
            .fill(.complete)
        ]
        _ = await make(environment).run(scope: scope)
        #expect(environment.requests.map(\.days) == [60, 3, 3, 6, 6, 12])
        #expect(environment.requests.map(\.from) == [
            "2025-09-03", "2025-10-30", "2025-10-27", "2025-10-21", "2025-10-15", "2025-10-03"
        ])
    }

    @Test func thirdPartialAfterShrinkingBacksOffAndBusyWaits() async {
        let environment = FakeDeepHistoryEnvironment()
        environment.answers = [.fill(.partial), .fill(.partial), .fill(.partial), .fill(.partial)]
        #expect(await make(environment).run(scope: scope)
            == .waiting(until: now.addingTimeInterval(60), reason: .retrying))
        #expect(environment.requests.map(\.days) == [60, 3, 3, 3])
        let busy = FakeDeepHistoryEnvironment()
        busy.answers = [.fill(.busy)]
        let other = SolarForecastSiteScope(accountScopeID: "b", siteID: "s")
        #expect(await make(busy).run(scope: other) == .waiting(until: now.addingTimeInterval(30), reason: .busy))
    }

    @Test func teslaThrottleWaitsAndIsHonoredBeforeAsking() async {
        let retryAt = now.addingTimeInterval(600)
        let environment = FakeDeepHistoryEnvironment()
        environment.answers = [.failure(MobileSolarHistoryFillError.rateLimited(retryAt: retryAt, isFallback: false))]
        #expect(await make(environment).run(scope: scope) == .waiting(until: retryAt, reason: .teslaLimited))
        let early = FakeDeepHistoryEnvironment()
        #expect(await make(early, clock: now.addingTimeInterval(60)).run(scope: scope)
            == .waiting(until: retryAt, reason: .teslaLimited))
        #expect(early.requests.isEmpty)
        let later = limited(1)
        _ = await make(later, clock: retryAt.addingTimeInterval(1)).run(scope: scope)
        #expect(later.requests.map(\.from) == ["2025-09-03"])
    }

    @Test func aDisabledAnswerFinishesAsUnavailable() async throws {
        let environment = FakeDeepHistoryEnvironment()
        environment.answers = [.disabled]
        #expect(await make(environment).run(scope: scope) == .finished(.historyUnavailable))
        #expect(try await deepStore.progress(scope: scope)?.phase == .finished(.historyUnavailable))
    }

    @Test func noTimeZoneIsUnavailable() async {
        let environment = FakeDeepHistoryEnvironment()
        environment.timeZone = nil
        #expect(await make(environment).run(scope: scope) == .unavailable)
        #expect(environment.requests.isEmpty)
    }

    @Test func reconnectPausesUntilResumed() async throws {
        try await expectPause(MobileSolarHistoryFillError.teslaReconnectRequired, .reconnectTesla)
    }

    @Test func signInPausesUntilResumed() async throws {
        try await expectPause(PWUsageAPIError.signInRequired, .signIn)
    }

    private func expectPause(_ error: any Error, _ reason: SiteDeepHistory.PauseReason) async throws {
        let environment = FakeDeepHistoryEnvironment()
        environment.answers = [.failure(error)]
        #expect(await make(environment).run(scope: scope) == .paused(reason))
        let again = FakeDeepHistoryEnvironment()
        #expect(await make(again).run(scope: scope) == .paused(reason))
        #expect(again.requests.isEmpty)
        try await deepStore.resume(scope: scope)
        let resumed = limited(1)
        _ = await make(resumed).run(scope: scope)
        #expect(resumed.requests.map(\.from) == ["2025-09-03"])
    }

    @Test func cancellationSavesNothing() async throws {
        let environment = FakeDeepHistoryEnvironment()
        environment.fillDelay = .seconds(30)
        let deep = make(environment)
        var run: Task<SiteDeepHistory.Outcome, Never>?
        environment.onFill = { run?.cancel() }
        run = Task { await deep.run(scope: scope) }
        #expect(await run?.value == .stopped)
        #expect(try await deepStore.progress(scope: scope) == nil)
        #expect(environment.stored.isEmpty)
    }

    @Test func progressSavedBeforeStopWasRecordedStillLoads() async throws {
        let json = """
        {"account-a|site-1":{"oldestChecked":"2026-10-24","phase":{"active":{}},"daysLoaded":9,"failures":0}}
        """
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data(json.utf8).write(to: directory.appendingPathComponent("deep-history.json"))
        let progress = try #require(try await deepStore.progress(scope: scope))
        #expect(progress.oldestChecked == "2026-10-24")
        #expect(!progress.userStopped)
        let environment = limited(1)
        _ = await make(environment).run(scope: scope)
        #expect(environment.requests.map(\.from) == ["2026-08-25"])
    }
}
