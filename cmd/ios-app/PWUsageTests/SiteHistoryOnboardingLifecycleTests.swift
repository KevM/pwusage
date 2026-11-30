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

    @Test func solarHealthReloadsWhenTheServerLayoutChanges() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("lifecycle-layout-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = try #require(Bundle(for: SolarFixtureAnchor.self)
            .url(forResource: "server-solar-system", withExtension: "json"))
        let body = try Data(contentsOf: url)
        let layout = ServerSolarLayoutRecords(
            api: nil, cache: ServerSolarSystemCache(directory: directory), legacy: nil,
            environment: .init(
                isUploadConfirmed: { _ in true }, activeAccountScopeID: { "account-a" },
                calendar: Calendar(identifier: .gregorian), now: Date.init))
        let runs = RunCounter()
        let suite = "lifecycle-health-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let health = SolarHealthModel(
            records: layout, cache: SolarHealthCache(directory: directory.appendingPathComponent("cache")),
            defaults: defaults, runner: { _, _, _, _, _ in runs.bump(); return nil })
        let probe = LifecycleProbe()
        let lifecycle = SiteHistoryOnboardingLifecycle(
            solarHealth: health, isHistoryEnabled: { _ in true }, scheduleBackground: { probe.scheduled.append($0) })
        await lifecycle.observeLayoutChanges(of: layout)
        try await layout.adopt(body, etag: "\"v1\"", scope: scope)
        lifecycle.activate(scope: scope)
        try await eventually { runs.count == 1 }
        let moved = try #require(String(bytes: body, encoding: .utf8))
            .replacingOccurrences(of: "\"latitude\": 37.77", with: "\"latitude\": 37.78")
        try await layout.adopt(Data(moved.utf8), etag: "\"v2\"", scope: scope)
        try await eventually { runs.count == 2 }
        // Another site's change is not this site's Solar Health.
        try await layout.adopt(
            body, etag: "\"v3\"", scope: SolarForecastSiteScope(accountScopeID: "account-a", siteID: "other"))
        try await staysTrue(for: .milliseconds(150)) { runs.count == 2 }
    }

    @Test func aRetiredLayoutDetectionLaunchCompletesAndAsksForNoMore() {
        let task = FakeBackgroundTask()
        var requests: [Date?] = []
        BackgroundSolarLayoutDetection.retire(task: task) { requests.append($0) }
        #expect(task.completedCount == 1)
        #expect(task.lastSuccess == true)
        #expect(requests == [nil])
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

private final class RunCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    var count: Int { lock.withLock { value } }
    func bump() { lock.withLock { value += 1 } }
}
