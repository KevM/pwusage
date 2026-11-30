import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// The lifecycle hosts older history and Solar Health in the foreground; the server runs
/// onboarding. Older-history behavior is in `SiteDeepHistoryTests` and `SiteDeepHistoryModelTests`.
@MainActor
@Suite("Site history lifecycle")
struct SiteHistoryLifecycleTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")

    @Test func activatingFollowsTheSiteAndStoppingForgetsIt() async throws {
        let lifecycle = SiteHistoryLifecycle()
        lifecycle.activate(scope: scope)
        #expect(lifecycle.lastScope == scope)
        await lifecycle.deactivate()
        #expect(lifecycle.lastScope == scope)
        lifecycle.stop()
        #expect(lifecycle.lastScope == nil)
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
        let lifecycle = SiteHistoryLifecycle(solarHealth: health)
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

    @Test func aRetiredBackgroundLaunchCompletesAndCancelsWhatIsPending() {
        let task = FakeBackgroundTask()
        var cancelled = 0
        RetiredBackgroundTasks.retire(task) { cancelled += 1 }
        #expect(task.completedCount == 1)
        #expect(task.lastSuccess == true)
        #expect(cancelled == 1)
    }

    @Test func bothRetiredIdentifiersStayPermitted() throws {
        let permitted = try #require(
            Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])
        for identifier in RetiredBackgroundTasks.identifiers { #expect(permitted.contains(identifier)) }
    }
}

private final class RunCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    var count: Int { lock.withLock { value } }
    func bump() { lock.withLock { value += 1 } }
}
