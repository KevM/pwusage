import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Automatic solar forecast foreground lifecycle")
struct AutomaticForecastLifecycleTests {
    @Test("A pending layout becomes detected on the next lookup after the server body has one")
    func pendingThenDetected() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false, uploadConfirmed: true)
        try await harness.serveSetup(pending: true)
        harness.coordinator.scenePhaseChanged(isActive: true)
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solarForecastState == .basic)
        guard case .enabled(_, _, let reason) = harness.coordinator.solarLayoutStatus else {
            Issue.record("Expected enabled status")
            return
        }
        #expect(reason == .pending)

        try await harness.serveSetup()
        harness.coordinator.invalidateSolarLayout()
        await harness.coordinator.loadTimingDetailAppeared()
        try await eventually {
            harness.coordinator.solarForecastSource == .openMeteo
        }
        guard case .enabled(_, let layout?, _) = harness.coordinator.solarLayoutStatus else {
            Issue.record("Expected a layout from the server body")
            return
        }
        #expect(!layout.planes.isEmpty)
    }

    @Test("Repeated appearances with a record start no history sync and no on-device detection")
    func appearancesWithRecordStartNothing() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        try await harness.setPending()
        harness.coordinator.scenePhaseChanged(isActive: true)
        await harness.coordinator.loadTimingDetailAppeared()
        await harness.coordinator.loadTimingDetailAppeared()
        // A record exists, so no history sync is due and nothing else reaches the network.
        #expect(harness.api.historyFetches.isEmpty)
        #expect(try await harness.records.record(scope: SolarForecastSiteScope(
            accountScopeID: "account-a", siteID: "site-a"))?.result == nil)
    }

    @Test("A role revoked on revalidation clears the automatic forecast")
    func revoked() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solarForecastSource == .openMeteo)
        // The server revokes the role and a history sync (e.g. background refresh) records it.
        harness.api.historyResponse = .disabled
        _ = try await harness.historyStore.sync(
            scope: SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a"),
            api: harness.api, now: harness.api.now
        )
        harness.coordinator.invalidateSolarLayout()
        await harness.coordinator.loadTimingDetailRefreshed()
        #expect(harness.coordinator.solarForecastSource == nil)
        #expect(harness.coordinator.solarForecastState == .basic)
        #expect(harness.coordinator.solarLayoutStatus == .disabled)
    }
}
