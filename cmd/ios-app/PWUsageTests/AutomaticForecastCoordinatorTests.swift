import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Automatic solar forecast coordinator")
struct AutomaticForecastCoordinatorTests {
    @Test("Without Solcast, a detected layout publishes the automatic forecast")
    func detectedLayoutPublishes() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solarForecastState == .enhanced)
        #expect(harness.coordinator.solarForecastSource == .openMeteo)
        let intervals = try #require(harness.coordinator.publishedForecastIntervals)
        #expect(intervals.allSatisfy { $0.powerKw == 2 })
        #expect(harness.coordinator.solarForecastAttribution == "Forecast by Open-Meteo.")
        #expect(harness.coordinator.solarLayoutStatus == AutomaticForecastHarness.detectedResponse)
    }

    @Test("Opening the day screen loads today's forecast once")
    func dayScreenLoadsForecast() async throws {
        let harness = await AutomaticForecastHarness()
        #expect(harness.coordinator.solarForecastPublication == nil)

        await harness.coordinator.dayScreenAppeared()
        try await eventually { harness.coordinator.solarForecastPublication != nil }
        let requests = await harness.automatic.requests.count

        await harness.coordinator.dayScreenAppeared()
        #expect(await harness.automatic.requests.count == requests, "A published forecast is not reloaded")
    }

    @Test("A changed layout drops the published forecast while the new one loads")
    func layoutChangeClearsOldForecast() async throws {
        let harness = await AutomaticForecastHarness()
        let coordinator = harness.coordinator
        await coordinator.loadTimingDetailAppeared()
        _ = try #require(coordinator.solarForecastPublication)
        let scope = try #require(coordinator.solarScope)
        try await harness.records.setManualLayout(ManualSolarLayoutFixtures.layout(), scope: scope)
        await harness.automatic.setHold(true)
        let refresh = Task { await coordinator.loadTimingDetailAppeared() }
        do {
            try await eventually { coordinator.solarLayoutStatus != AutomaticForecastHarness.detectedResponse }
            #expect(coordinator.solarForecastPublication == nil)
        } catch {
            refresh.cancel()
            await harness.automatic.resume()
            await refresh.value
            throw error
        }
        await harness.automatic.resume()
        await refresh.value
        #expect(await harness.automatic.requests.last?.layout?.isManual == true)
        #expect(coordinator.solarForecastPublication != nil)
    }

    @Test("A persisted sync result overrides stale in-memory history availability", arguments: [true, false])
    func persistedEligibilityWins(persistedEnabled: Bool) async throws {
        let harness = await AutomaticForecastHarness()
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        harness.api.historyResponse = persistedEnabled
            ? .enabled(timeZone: .gmt, days: [], nextFrom: nil) : .disabled
        _ = try await harness.historyStore.sync(scope: scope, api: harness.api, now: harness.api.now)
        harness.coordinator.historyEnabled = !persistedEnabled
        let fetches = harness.api.forecastHistoryFetches.count

        await harness.coordinator.loadTimingDetailAppeared()

        #expect(harness.api.forecastHistoryFetches.count == fetches + (persistedEnabled ? 0 : 1))
        #expect(harness.coordinator.historyEnabled == persistedEnabled)
        #expect((harness.coordinator.solarLayoutStatus == .disabled) == !persistedEnabled)
        #expect((harness.coordinator.solarForecastSource == .openMeteo) == persistedEnabled)
    }

    @Test("Without history: no actuals, no automatic refresh, basic estimate")
    func disabled() async throws {
        let harness = await AutomaticForecastHarness()
        harness.api.historyResponse = .disabled
        harness.coordinator.historyEnabled = false
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solarForecastState == .basic)
        #expect(harness.coordinator.solarForecastSource == nil)
        #expect(harness.coordinator.householdPattern != nil)
        #expect(await harness.automatic.refreshes == 0)
    }

    @Test("Low confidence keeps the basic estimate and exposes the reason")
    func lowConfidence() async throws {
        let harness = await AutomaticForecastHarness()
        try await harness.setLowConfidence()
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solarForecastState == .basic)
        guard case .enabled(_, _, let reason) = harness.coordinator.solarLayoutStatus else {
            Issue.record("Expected enabled status")
            return
        }
        #expect(reason == .lowConfidence)
        #expect(await harness.automatic.refreshes == 0)
    }

    @Test("Correction scales the automatic forecast; failed actuals leave it raw")
    func correction() async throws {
        let harness = await AutomaticForecastHarness()
        try await harness.seedCorrection(ratio: 0.8, providerID: .openMeteo, fingerprint: "stub")
        await harness.coordinator.loadTimingDetailAppeared()
        let corrected = try #require(harness.coordinator.publishedForecastIntervals)
        #expect(corrected.allSatisfy { abs($0.powerKw - 1.6) < 1e-9 })

        let failing = await AutomaticForecastHarness()
        await failing.coordinator.loadTimingDetailAppeared()
        #expect(failing.coordinator.publishedForecastIntervals?.allSatisfy { $0.powerKw == 2 } == true)
    }

    @Test("A suspended site A response is dropped after switching to site B")
    func siteSwitchDropsOldResponse() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.automatic.setHold(true)
        let pending = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventually { harness.coordinator.forecastOperationPending }
        harness.coordinator.selectSite("site-b")
        await harness.automatic.resume()
        await pending.value
        #expect(harness.coordinator.solarForecastSource == nil)
        #expect(harness.coordinator.publishedForecastIntervals == nil)
        #expect(harness.coordinator.solarLayoutStatus == nil)
    }

    @Test("Diagnostics name the provider, revision, age, coverage and factors without secrets")
    func diagnostics() async throws {
        let harness = await AutomaticForecastHarness()
        try await harness.seedCorrection(ratio: 0.8, providerID: .openMeteo, fingerprint: "stub")
        await harness.coordinator.loadTimingDetailAppeared()
        let diagnostics = try #require(await harness.coordinator.solarForecastDiagnostics())
        let source = try #require(diagnostics.source)
        #expect(source.providerID == "open-meteo")
        #expect(source.configurationRevision == "stub")
        #expect(source.ageMinutes == 0)
        #expect(source.coverageEnd > source.coverageStart)
        #expect(source.sameDaySamples > 0)
        #expect(source.dayAheadFactors.values.allSatisfy { abs($0 - 0.8) < 1e-9 })
    }
    @Test("Automatic provider failures remain available to diagnostics")
    func failedAutomaticAttemptIsDiagnosable() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.automatic.setFailing(true)
        await harness.coordinator.loadTimingDetailAppeared()
        let diagnostics = try #require(await harness.coordinator.solarForecastDiagnostics())
        #expect(diagnostics.automaticProviderID == "open-meteo")
        #expect(diagnostics.automaticRefreshOutcome != nil)
        #expect(harness.coordinator.solarForecastUnavailableReason == .forecastNotUsable)
        #expect(harness.coordinator.publishedForecastIntervals == nil)
    }

    @Test("A cached disabled status rechecks immediately after the gate is removed")
    func cachedDisabledStatusRechecksImmediately() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        try await harness.setNeedsLocation()
        harness.api.historyResponse = .disabled

        // Cold start learns disabled
        await harness.coordinator.refreshSolarForecast(manual: false)
        #expect(harness.coordinator.solarLayoutStatus == .disabled)
        #expect(!harness.coordinator.historyEnabled)

        // The server no longer uses an eligibility role, so a stale cached denial must not wait
        // for its 24-hour TTL or a user-initiated refresh.
        let initialFetches = harness.api.forecastHistoryFetches.count
        harness.api.historyResponse = .enabled(timeZone: .gmt, days: [], nextFrom: nil)
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.api.forecastHistoryFetches.count > initialFetches)
        #expect(harness.coordinator.historyEnabled)
        guard case .enabled(_, _, let reason) = harness.coordinator.solarLayoutStatus else {
            Issue.record("Expected enabled status after the stale denial recheck")
            return
        }
        #expect(reason == .needsLocation)
    }

    @Test("Site switch during history sync drops the old lookup and leaves the new site unchanged")
    func siteSwitchDuringHistorySyncLeavesNewSiteUnchanged() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        harness.api.holdHistory = true
        let pending = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventually { harness.api.forecastHistoryFetches.count == 1 }
        harness.coordinator.selectSite("site-b")
        harness.api.historyError = PWUsageAPIError.invalidResponse
        harness.api.resumeHistory()
        await pending.value
        #expect(harness.coordinator.historyEnabled)
        #expect(harness.coordinator.solarLayoutStatus == nil)
    }

    @Test("Offline history recheck with a cached layout record preserves unavailable status")
    func offlineHistoryRecheckWithCachedRecordPreservesUnavailableStatus() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        harness.api.historyResponse = .disabled
        await harness.coordinator.refreshSolarForecast(manual: false)
        #expect(harness.coordinator.solarLayoutStatus == .disabled)

        try await harness.setNeedsLocation()
        harness.coordinator.historyEnabled = true
        harness.coordinator.invalidateSolarLayout()
        harness.api.historyError = PWUsageAPIError.invalidResponse
        await harness.coordinator.refreshSolarForecast(manual: true)

        #expect(!harness.coordinator.historyEnabled)
        #expect(harness.coordinator.solarLayoutStatus == .disabled)
    }

    @Test("Superseded lookup operation does not consume layout invalidation flag")
    func supersededLookupDoesNotConsumeInvalidationFlag() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        harness.coordinator.invalidateSolarLayout()
        let staleResponse = await harness.coordinator.solarLayoutLookup(
            siteID: "site-1",
            operation: harness.coordinator.forecastGeneration - 1
        )
        #expect(staleResponse == nil)
        #expect(harness.coordinator.layoutInvalidated)
    }

    @Test("Restoring history availability picks up the layout the server found")
    func restoringHistoryAvailabilityReadsServerLayout() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false, uploadConfirmed: true)
        try await harness.serveSetup(pending: true)
        harness.api.historyResponse = .disabled
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        _ = try await harness.historyStore.sync(scope: scope, api: harness.api, now: harness.api.now)

        await harness.coordinator.refreshSolarForecast(manual: false)
        #expect(harness.coordinator.solarLayoutStatus == .disabled)
        #expect(!harness.coordinator.historyEnabled)

        try await harness.serveSetup()
        harness.api.historyResponse = .enabled(timeZone: .gmt, days: [], nextFrom: nil)
        harness.coordinator.invalidateSolarLayout()
        await harness.coordinator.refreshSolarForecast(manual: true)

        try await eventually {
            guard case .enabled(_, let layout?, _) = harness.coordinator.solarLayoutStatus else { return false }
            return !layout.planes.isEmpty && harness.coordinator.solarForecastSource == .openMeteo
        }
    }
}
