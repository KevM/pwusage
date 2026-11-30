import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
private final class LifecycleProbe {
    var scheduled: [Date?] = []
    var historyEnabled = true
}

/// The lifecycle hosts older history and Solar Health; onboarding runs on the server, so nothing
/// here fills history for it. Older-history behavior is in `SiteDeepHistoryBackgroundTests`.
@MainActor
@Suite("Site history onboarding lifecycle")
struct SiteHistoryOnboardingLifecycleTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")
    /// 2026-11-02 12:00 in Chicago (CST).
    private let start = Date(timeIntervalSince1970: 1_793_642_400)

    private func make(_ probe: LifecycleProbe) -> SiteHistoryOnboardingLifecycle {
        SiteHistoryOnboardingLifecycle(
            isHistoryEnabled: { _ in probe.historyEnabled },
            scheduleBackground: { probe.scheduled.append($0) })
    }

    @Test func activatingNoLongerRunsOnboarding() async throws {
        let probe = LifecycleProbe()
        let lifecycle = make(probe)
        lifecycle.activate(scope: scope)
        #expect(lifecycle.lastScope == scope)
        await lifecycle.deactivate()
        #expect(probe.scheduled == [nil])
    }

    @Test func aBackgroundOpportunityWithoutAWalkAsksForNothing() async {
        let probe = LifecycleProbe()
        let lifecycle = make(probe)
        #expect(await lifecycle.runInBackground(scope: scope) == nil)
        probe.historyEnabled = false
        #expect(await lifecycle.runInBackground(scope: scope) == nil)
    }

    @Test func stoppingWithdrawsTheBackgroundRequest() async {
        let probe = LifecycleProbe()
        let lifecycle = make(probe)
        lifecycle.activate(scope: scope)
        lifecycle.stop()
        #expect(probe.scheduled == [nil])
        #expect(lifecycle.lastScope == nil)
        await lifecycle.deactivate()
        #expect(probe.scheduled == [nil])
    }

    @Test func aBackgroundLaunchWithoutASessionAsksForNothing() async throws {
        let probe = LifecycleProbe()
        let lifecycle = make(probe)
        let task = FakeBackgroundTask()
        BackgroundSiteHistoryOnboarding.handleLaunch(
            task: task, lifecycle: lifecycle, dueScope: { nil }, reschedule: { probe.scheduled.append($0) })
        try await eventually { task.completedCount == 1 }
        #expect(task.lastSuccess == false)
        #expect(probe.scheduled == [nil])
    }

    @Test func aBackgroundLaunchRunsAndReschedulesOnce() async throws {
        let probe = LifecycleProbe()
        let lifecycle = make(probe)
        let task = FakeBackgroundTask()
        BackgroundSiteHistoryOnboarding.handleLaunch(
            task: task, lifecycle: lifecycle, dueScope: { scope }, reschedule: { probe.scheduled.append($0) })
        try await eventually { task.completedCount == 1 }
        #expect(task.lastSuccess == true)
        #expect(probe.scheduled == [nil])
    }

    @Test func theBackgroundRequestNeedsTheNetworkButNotPower() {
        let request = BackgroundSiteHistoryOnboarding.request(earliest: start)
        #expect(request.identifier == BackgroundSiteHistoryOnboarding.identifier)
        #expect(request.requiresNetworkConnectivity)
        #expect(!request.requiresExternalPower)
        #expect(request.earliestBeginDate == start)
    }
}
