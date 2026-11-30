import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
final class StubHomeLocationProvider: HomeLocationProviding {
    var result: Result<SolarHomeLocation, any Error>
    var beforeAnswer: (() -> Void)?
    private(set) var requests = 0

    init(_ result: Result<SolarHomeLocation, any Error>) { self.result = result }

    func currentRoundedLocation() async throws -> SolarHomeLocation {
        requests += 1
        beforeAnswer?()
        return try result.get()
    }
}

@MainActor
@Suite("Sharing the home location from the app")
struct SolarLocationCoordinatorTests {
    private static let home = SolarHomeLocation(latitude: 43.39, longitude: -87.87, source: .device)

    @Test("Denied permission posts nothing and keeps the history path")
    func denied() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        try await harness.setNeedsLocation()
        await harness.coordinator.loadTimingDetailAppeared()
        let result = await harness.coordinator.shareHomeLocation(
            confirmedSiteID: "site-a", provider: StubHomeLocationProvider(.failure(HomeLocationError.denied))
        )
        #expect(result == .denied)
        #expect(harness.coordinator.solarForecastState == .basic)
        #expect(SolarLocationShareResult.denied.offersOpenSettings)
        #expect(SolarLocationShareResult.restricted.offersOpenSettings)
        #expect(!SolarLocationShareResult.unavailable.offersOpenSettings)
    }

    @Test("A site change after confirmation posts nothing")
    func siteChanged() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        let provider = StubHomeLocationProvider(.success(Self.home))
        provider.beforeAnswer = { harness.coordinator.selectSite("site-b") }
        let result = await harness.coordinator.shareHomeLocation(confirmedSiteID: "site-a", provider: provider)
        #expect(result == .cancelled)
        let wrongSite = await harness.coordinator.shareHomeLocation(confirmedSiteID: "site-a", provider: provider)
        #expect(wrongSite == .cancelled)
        #expect(provider.requests == 1, "No permission prompt for a site that is no longer selected")
    }

    @Test("A shared location is saved to the server and shows pending")
    func sharedThenPending() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        try await harness.setNeedsLocation()
        await harness.coordinator.loadTimingDetailAppeared()
        await harness.setupAPI.setWriteNext(
            try SolarSetupFixture.fetch(latitude: 43.39, longitude: -87.87, withLayout: false))
        let result = await harness.coordinator.shareHomeLocation(
            confirmedSiteID: "site-a", provider: StubHomeLocationProvider(.success(Self.home))
        )
        #expect(result == .shared)
        #expect(harness.coordinator.solarLayoutStatus == .enabled(location: Self.home, layout: nil, reason: .pending))
    }

    @Test("A shared location starts no on-device detection; the server's layout shows on the next lookup")
    func sharedThenServerDetects() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        try await harness.setNeedsLocation()
        await harness.coordinator.loadTimingDetailAppeared()
        await harness.setupAPI.setWriteNext(
            try SolarSetupFixture.fetch(latitude: 43.39, longitude: -87.87, withLayout: false))
        let result = await harness.coordinator.shareHomeLocation(
            confirmedSiteID: "site-a", provider: StubHomeLocationProvider(.success(Self.home))
        )
        #expect(result == .shared)
        try await staysTrue {
            harness.coordinator.solarLayoutStatus == .enabled(location: Self.home, layout: nil, reason: .pending)
        }
        #expect(harness.coordinator.solarForecastState == .basic)
    }

    @Test("A layout the server finds later reaches the dashboard when the setup changes")
    func serverLayoutChangeReloadsDashboard() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false, uploadConfirmed: true)
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        await harness.setupAPI.setNext(
            try SolarSetupFixture.fetch(latitude: 43.39, longitude: -87.87, withLayout: false))
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solarForecastState == .basic)

        await harness.setupAPI.setNext(try SolarSetupFixture.fetch(latitude: 43.39, longitude: -87.87, manual: false))
        try await harness.solarSetup.refresh(scope: scope)
        harness.coordinator.solarSetupChanged(scope: scope)

        try await eventually { harness.coordinator.solarForecastSource == .openMeteo }
    }

    @Test("Refining an estimated location keeps the forecast, then stops offering refinement")
    func refineEstimated() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solarForecastSource == .openMeteo)
        await harness.setupAPI.setWriteNext(
            try SolarSetupFixture.fetch(latitude: 43.39, longitude: -87.87, manual: false))
        let result = await harness.coordinator.shareHomeLocation(
            confirmedSiteID: "site-a", provider: StubHomeLocationProvider(.success(Self.home))
        )
        #expect(result == .shared)
        #expect(harness.coordinator.solarForecastSource == .openMeteo)
        #expect(SolarLocationInvitation.kind(status: harness.coordinator.solarLayoutStatus) == nil)
    }
}
