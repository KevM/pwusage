import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Smart Shift sign-in warm-up and in-flight forecast sharing")
struct SmartShiftWarmupTests {
    @Test("A second non-forced EV forecast request joins the in-flight one instead of restarting it")
    func secondNonForcedForecastJoinsInFlight() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdForecast = true
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: "account",
            now: { EvPlanFixtures.date("2026-12-10T02:00:00Z") }, timerInterval: nil
        )
        coordinator.evChargeNotificationScheduler = nil
        coordinator.evPlanStore = EvPlanFixtures.makeStore()
        coordinator.restoreEvPlan()

        let first = Task { await coordinator.refreshEvCalendarForecast() }
        try await eventually { api.forecastIsPending }
        #expect(api.fetchCount == 1)

        let second = Task { await coordinator.refreshEvCalendarForecast() }
        try await staysTrue(for: .milliseconds(60)) { api.fetchCount == 1 }

        api.releaseForecast()
        let firstAnswered = await first.value
        let secondAnswered = await second.value

        #expect(firstAnswered)
        #expect(secondAnswered)
        #expect(api.fetchCount == 1)
        #expect(coordinator.evForecastState == .loaded(api.forecast))
    }

    @Test("Cancelling the first caller still publishes the EV forecast for a joining caller")
    func cancelledFirstCallerStillPublishesForJoiningCaller() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdForecast = true
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: "account",
            now: { EvPlanFixtures.date("2026-12-10T02:00:00Z") }, timerInterval: nil
        )
        coordinator.evChargeNotificationScheduler = nil
        coordinator.evPlanStore = EvPlanFixtures.makeStore()
        coordinator.restoreEvPlan()

        let first = Task { await coordinator.refreshEvCalendarForecast() }
        try await eventually { api.forecastIsPending }

        first.cancel()
        let second = Task { await coordinator.refreshEvCalendarForecast() }
        try await staysTrue(for: .milliseconds(60)) { api.fetchCount == 1 }

        api.releaseForecast()
        let firstAnswered = await first.value
        let secondAnswered = await second.value

        #expect(!firstAnswered)
        #expect(secondAnswered)
        #expect(api.fetchCount == 1)
        #expect(coordinator.evForecastState == .loaded(api.forecast))
    }

    @Test("Signing in warms Smart Shift jobs and EV forecast in the background")
    func signInWarmsSmartShift() async throws {
        let site = PWUsageAppModelTests.site("site-1")
        let api = ApplicationAPISpy(sites: [site])
        let evAPI = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(siteID: "site-1"))
        let defaults = try makeDefaults()
        let model = PWUsageAppModel(
            configuration: try PWUsageAppModelTests.makeConfiguration(),
            api: api,
            userDefaults: defaults,
            coordinatorFactory: { siteID, accountScopeID in
                let coordinator = DashboardCoordinator(
                    siteID: siteID, api: evAPI, accountScopeID: accountScopeID,
                    now: { EvPlanFixtures.date("2026-12-10T02:00:00Z") }, timerInterval: nil
                )
                coordinator.evChargeNotificationScheduler = nil
                coordinator.evPlanStore = EvPlanFixtures.makeStore()
                return coordinator
            }
        )

        await model.installAuthorizedSites([site], generation: model.claimSiteInstall())

        try await eventually {
            api.jobsSiteIDs.contains("site-1") && evAPI.fetchCount == 1
        }
        #expect(model.loadProfileStore(siteID: "site-1").loadState == JobsLoadState.loaded)
    }

    @Test("Switching sites warms the newly selected site's Smart Shift jobs")
    func selectSiteWarmsJobs() async throws {
        let site1 = PWUsageAppModelTests.site("site-1")
        let site2 = PWUsageAppModelTests.site("site-2")
        let api = ApplicationAPISpy(sites: [site1, site2])
        let defaults = try makeDefaults()
        let model = PWUsageAppModel(
            configuration: try PWUsageAppModelTests.makeConfiguration(),
            api: api,
            userDefaults: defaults
        )

        await model.installAuthorizedSites([site1, site2], generation: model.claimSiteInstall())
        try await eventually { api.jobsSiteIDs.contains("site-1") }

        model.selectSite(site2)
        try await eventually { api.jobsSiteIDs.contains("site-2") }
        #expect(model.loadProfileStore(siteID: "site-2").loadState == JobsLoadState.loaded)
    }

    private func makeDefaults() throws -> UserDefaults {
        let suiteName = "SmartShiftWarmupTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        return defaults
    }
}
