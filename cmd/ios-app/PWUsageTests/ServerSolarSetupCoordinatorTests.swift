import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// The coordinator reads the solar setup through the server adapter and writes to the server;
/// nothing here starts on-device layout detection.
@MainActor
@Suite("Solar setup through the server")
struct ServerSolarSetupCoordinatorTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")

    private func fetch() throws -> SolarSystemFetch { try SolarSetupFixture.fetch() }

    @Test("Saving a home location sends it to the server and starts no detection")
    func saveHomeLocationWritesToServer() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try fetch())
        let chosen = SolarHomeLocation(latitude: 43.04123, longitude: -87.90987, source: .searched)

        let result = await harness.coordinator.saveHomeLocation(chosen, confirmedSiteID: "site-a")

        #expect(result == .shared)
        #expect(await harness.setupAPI.calls.contains("saveLocation"))
        #expect(await harness.setupAPI.lastLocation
            == SolarHomeLocation(latitude: 43.04, longitude: -87.91, source: .searched))
        // Detection would have written a result into the phone's own store.
        for _ in 0 ..< 50 { await Task.yield() }
        #expect(try await harness.records.record(scope: scope) == nil)
    }

    @Test("Saving a manual layout sends it to the server, and clearing deletes it")
    func saveManualLayoutWritesToServer() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setNext(try fetch())

        #expect(await harness.coordinator.saveManualLayout(DemoSolarHealth.manualLayout))
        #expect(await harness.coordinator.saveManualLayout(nil))

        #expect(await harness.setupAPI.calls == ["saveManualLayout", "clearManualLayout"])
    }

    @Test("A second lookup within five minutes sends no request; invalidating asks again")
    func layoutLookupRefreshesWithinFiveMinutes() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setNext(try fetch())
        let coordinator = harness.coordinator
        _ = await coordinator.solarLayoutLookup(siteID: "site-a", operation: coordinator.forecastGeneration)
        let first = await harness.setupAPI.calls.filter { $0 == "fetch" }.count
        #expect(first == 1)

        _ = await coordinator.solarLayoutLookup(siteID: "site-a", operation: coordinator.forecastGeneration)
        #expect(await harness.setupAPI.calls.filter { $0 == "fetch" }.count == 1)

        coordinator.invalidateSolarLayout()
        _ = await coordinator.solarLayoutLookup(siteID: "site-a", operation: coordinator.forecastGeneration)
        #expect(await harness.setupAPI.calls.filter { $0 == "fetch" }.count == 2)
    }

    @Test("Opening Solar System revalidates a cached manual layout independently of the forecast")
    func openingSolarSystemRevalidatesLayout() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false, uploadConfirmed: true)
        let coordinator = DashboardCoordinator(
            siteID: scope.siteID, api: harness.api, accountScopeID: scope.accountScopeID,
            records: harness.solarSetup, solarSetup: harness.solarSetup
        )
        await harness.setupAPI.setNext(try fetch())
        try await harness.solarSetup.refresh(scope: scope)
        #expect(await coordinator.manualLayoutRecord()?.manualLayout != nil)
        await harness.setupAPI.setNext(try SolarSetupFixture.fetch(manual: false))

        await coordinator.solarSettingsAppeared()

        let record = try #require(await coordinator.manualLayoutRecord())
        #expect(record.manualLayout == nil)
        #expect(await harness.setupAPI.lastEtag == "\"v1\"")
    }

    @Test("A layout only the server body holds shows as detected, with no local fallback")
    func serverBodyAloneYieldsDetectedLayout() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false, uploadConfirmed: true)
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solarForecastSource == nil)
        try await harness.serveSetup()
        harness.coordinator.invalidateSolarLayout()
        await harness.coordinator.loadTimingDetailAppeared()

        guard case .enabled(_, let layout?, _) = harness.coordinator.solarLayoutStatus else {
            Issue.record("Expected a layout from the server body")
            return
        }
        #expect(!layout.planes.isEmpty)
        #expect(harness.coordinator.solarForecastSource == .openMeteo)
        #expect(try await harness.records.record(scope: scope) == nil)
    }

    @Test("The demo reads its bundled fixture and saves edits in memory, with no network")
    func demoReadsFixtureWithoutNetwork() async throws {
        let suiteName = "pwusage.demo.tests.\(UUID().uuidString)"
        let model = DemoSession.makeModel(suiteName: suiteName)
        defer { DemoSession.tearDown(suiteName: suiteName) }
        let demoScope = SolarForecastSiteScope(accountScopeID: DemoSession.accountScopeID, siteID: DemoFixtures.site.id)

        let record = try #require(try await model.solarSetup.record(scope: demoScope))

        #expect(record.location == SolarHomeLocation(latitude: 37.77, longitude: -122.42, source: .device))
        #expect(record.result?.planes.count == 2)
        #expect(record.manualLayout?.systems.first?.faces.count == 2)
        // The demo's own offline API takes writes; nothing real is reached.
        let layout = DemoSolarHealth.manualLayout
        try await model.solarSetup.setManualLayout(layout, scope: demoScope)
        #expect(try await model.solarSetup.record(scope: demoScope)?.manualLayout?.systems.count == 1)
        try await model.solarSetup.setManualLayout(nil, scope: demoScope)
        #expect(try await model.solarSetup.record(scope: demoScope)?.manualLayout == nil)
        let moved = SolarHomeLocation(latitude: 40.7128, longitude: -74.0060, source: .map)
        try await model.solarSetup.setLocation(moved, scope: demoScope)
        #expect(try await model.solarSetup.record(scope: demoScope)?.location?.latitude == 40.71)
    }

    @Test("Signing out clears the server cache")
    func signOutClearsServerCache() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ServerSolarSystemCache(directory: folder.appendingPathComponent("server"))
        let serverRecords = ServerSolarLayoutRecords(
            api: nil, cache: cache, legacy: nil,
            environment: .init(
                isUploadConfirmed: { _ in true }, activeAccountScopeID: { "account-a" },
                calendar: Calendar(identifier: .gregorian), now: Date.init
            )
        )
        guard case .body(_, let data, let etag) = try fetch() else { return }
        try await serverRecords.adopt(data, etag: etag, scope: scope)
        #expect(await cache.entry(scope: scope) != nil)
        let local = SolarLayoutRecordStore(directory: folder.appendingPathComponent("records")) { nil }
        let cleanup = SolarSessionCleanup(
            historyStore: SolarHistoryStore(directory: folder.appendingPathComponent("history")),
            layoutRecordStore: local, serverRecords: serverRecords,
            cloudSync: try cloudSync(store: local, folder: folder)
        )

        try await cleanup.signOut()

        #expect(await ServerSolarSystemCache(directory: folder.appendingPathComponent("server"))
            .entry(scope: scope) == nil)
    }

    nonisolated private func cloudSync(store: SolarLayoutRecordStore, folder: URL) throws -> SolarLayoutCloudSync {
        let defaults = try #require(UserDefaults(suiteName: "SolarSetup.\(UUID().uuidString)"))
        return SolarLayoutCloudSync(
            store: store, userDefaults: defaults,
            stateURL: folder.appendingPathComponent("state.json")
        )
    }
}
