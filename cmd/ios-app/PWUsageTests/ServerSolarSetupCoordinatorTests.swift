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

    @Test("The demo reads its bundled fixture and never reaches a network")
    func demoReadsFixtureWithoutNetwork() async throws {
        let suiteName = "pwusage.demo.tests.\(UUID().uuidString)"
        let model = DemoSession.makeModel(suiteName: suiteName)
        defer { DemoSession.tearDown(suiteName: suiteName) }
        let demoScope = SolarForecastSiteScope(accountScopeID: DemoSession.accountScopeID, siteID: DemoFixtures.site.id)

        let record = try #require(try await model.solarSetup.record(scope: demoScope))

        #expect(record.location == SolarHomeLocation(latitude: 37.77, longitude: -122.42, source: .device))
        #expect(record.result?.planes.count == 2)
        #expect(record.manualLayout?.systems.first?.faces.count == 2)
        // With no API the adapter cannot refresh; writes are refused rather than sent anywhere.
        await #expect(throws: ServerSolarLayoutRecordsError.unavailable) {
            try await model.solarSetup.setManualLayout(nil, scope: demoScope)
        }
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
            stateURL: folder.appendingPathComponent("state.json"),
            systemFieldsURL: folder.appendingPathComponent("fields.json"),
            pendingScopesURL: folder.appendingPathComponent("pending.json")
        )
    }
}
