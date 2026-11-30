import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
private final class OnboardingAppAPI: PWUsageApplicationAPI {
    static let sites = [
        MobileSite(id: "site-a", name: "Home", utility: "Test"),
        MobileSite(id: "site-b", name: "Cabin", utility: "Test")]

    func fetchSites() async throws -> [MobileSite] { Self.sites }
    func fetchLive(siteID: String, refresh: Bool) async throws -> MobileLiveResponse {
        throw PWUsageAPIError.invalidResponse
    }
    func fetchBill(siteID: String) async throws -> MobileBillResponse { throw PWUsageAPIError.invalidResponse }
    func fetchLoadPlanningContext(siteID: String) async throws -> MobileLoadPlanningContextResponse {
        throw PWUsageAPIError.invalidResponse
    }
    func exchangeSession(_ exchange: MobileSessionExchange) async throws -> MobileSessionCredential {
        MobileSessionCredential(cookies: [])
    }
    func store(_ credential: MobileSessionCredential) {}
    func logout() async throws {}
    func clearSiteAuthCookie() {}
}

@MainActor
private final class ScheduleProbe { var scheduled: [Date?] = [] }

@MainActor
@Suite("App model history onboarding")
struct PWUsageAppModelHistoryOnboardingTests {
    private let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    private func makeLifecycle(probe: ScheduleProbe) -> SiteHistoryOnboardingLifecycle {
        SiteHistoryOnboardingLifecycle(
            isHistoryEnabled: { _ in true }, scheduleBackground: { probe.scheduled.append($0) })
    }

    /// The server's body for every site, cut from the shared fixture.
    private func makeProgress(
        _ api: FakeSolarSetupAPI, suite: String
    ) -> SolarSetupProgressModel {
        let records = ServerSolarLayoutRecords(
            api: api, cache: ServerSolarSystemCache(directory: directory), legacy: nil,
            environment: .init(
                isUploadConfirmed: { _ in true },
                activeAccountScopeID: {
                    UserDefaults(suiteName: suite)?.string(forKey: PWUsageAppModel.accountScopeDefaultsKey)
                },
                calendar: Calendar(identifier: .gregorian), now: Date.init))
        return SolarSetupProgressModel(
            records: records, api: api, sleep: { _ in try await Task.sleep(for: .seconds(3600)) })
    }

    private func makeModel(
        historyOnboarding: SiteHistoryOnboardingLifecycle, api: FakeSolarSetupAPI? = nil, isDemo: Bool = false
    ) throws -> PWUsageAppModel {
        let suite = "PWUsageAppModelHistoryOnboardingTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        return PWUsageAppModel(
            configuration: try AppConfiguration(apiOriginString: "https://pwusage.test", allowUnlistedHost: true),
            api: OnboardingAppAPI(), userDefaults: defaults, historyOnboarding: historyOnboarding,
            solarProgress: api.map { makeProgress($0, suite: suite) }, isDemo: isDemo
        )
    }

    @Test("A verified foreground session shows the server's progress for the selected site only")
    func followsTheSelectedSite() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let lifecycle = makeLifecycle(probe: ScheduleProbe())
        let model = try makeModel(historyOnboarding: lifecycle, api: api)
        model.scenePhaseChanged(isActive: true)
        await model.bootstrap()
        #expect(lifecycle.lastScope?.siteID == "site-a")
        try await eventually { model.siteHistoryStatus?.scope.siteID == "site-a" }
        #expect(model.siteHistoryStatus?.onboarding?.phase == .active)

        model.selectSite(OnboardingAppAPI.sites[1])
        #expect(model.siteHistoryStatus == nil, "Site A's status must not show for site B")
        #expect(lifecycle.lastScope?.siteID == "site-b")
        try await eventually { model.siteHistoryStatus?.scope.siteID == "site-b" }
        lifecycle.stop()
    }

    @Test("Watching follows what is on screen and the scene; seeing the reveal acknowledges it once")
    func watchingAndReveal() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let model = try makeModel(historyOnboarding: makeLifecycle(probe: ScheduleProbe()), api: api)
        model.scenePhaseChanged(isActive: true)
        await model.bootstrap()
        try await eventually { model.siteHistoryStatus?.isRevealOwed == true }
        model.setWatchingSolarSetup(.banner, true)
        model.setWatchingSolarSetup(.solarSystem, true)
        model.setWatchingSolarSetup(.banner, false)
        #expect(model.solarSetupWatchers == [.solarSystem])
        model.solarSystemRevealSeen()
        model.solarSystemRevealSeen()
        try await eventuallyAsync { await api.acknowledgements == 1 }
        #expect(model.siteHistoryStatus?.isRevealOwed == false)
        model.scenePhaseChanged(isActive: false)
        model.setWatchingSolarSetup(.solarSystem, false)
        #expect(model.solarSetupWatchers.isEmpty)
        await model.signOut()
        #expect(model.solarProgress.status == nil)
    }

    @Test("A missing location waits for iCloud records; a saved one never does")
    func missingLocationWaitsForCloudRecords() {
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        let onboarding = SiteHistoryStatus.Onboarding(phase: .active, nextAttemptAt: nil)
        let missing = SiteHistoryStatus(scope: scope, onboarding: onboarding)
        let saved = SiteHistoryStatus(
            scope: scope, onboarding: onboarding,
            homeLocation: SolarHomeLocation(latitude: 43.4, longitude: -87.9, source: .device))
        #expect(PWUsageAppModel.visibleHistoryStatus(missing, awaitingCloudRecords: true) == nil)
        #expect(PWUsageAppModel.visibleHistoryStatus(missing, awaitingCloudRecords: false) == missing)
        #expect(PWUsageAppModel.visibleHistoryStatus(saved, awaitingCloudRecords: true) == saved)
    }

    @Test("Leaving the foreground asks for background time; signing out withdraws it")
    func backgroundAndSignOut() async throws {
        let probe = ScheduleProbe()
        let lifecycle = makeLifecycle(probe: probe)
        let model = try makeModel(historyOnboarding: lifecycle)
        model.scenePhaseChanged(isActive: true)
        await model.bootstrap()
        #expect(lifecycle.lastScope != nil)

        model.scenePhaseChanged(isActive: false)
        try await eventually { probe.scheduled.count == 1 }

        await model.signOut()
        #expect(probe.scheduled.last == .some(nil))
        #expect(lifecycle.lastScope == nil)
    }

    @Test("The banner opens Solar System in Settings, at the location step when asked")
    func openSolarSystem() throws {
        let model = try makeModel(historyOnboarding: makeLifecycle(probe: ScheduleProbe()))
        model.openSolarSystem()
        #expect(model.selectedTab == .settings)
        #expect(model.settingsPath == [.solarSystem()])
        model.openSolarSystem(focusingLocation: true)
        #expect(model.settingsPath == [.solarSystem(.root(startsAtLocation: true))])
        model.resetNavigation()
        #expect(model.settingsPath.isEmpty)
    }

    @Test("The banner hides while Solar System is on screen")
    func bannerHidesOnSolarSystem() throws {
        let model = try makeModel(historyOnboarding: makeLifecycle(probe: ScheduleProbe()))
        #expect(!model.isShowingSolarSystem)
        model.openSolarSystem()
        #expect(model.isShowingSolarSystem)
        model.selectTab(.home)
        #expect(!model.isShowingSolarSystem)
        model.selectTab(.settings)
        model.settingsPath = [.ratePlans]
        #expect(!model.isShowingSolarSystem)
    }

    #if DEBUG
        @Test("The Debug reset restarts the selected site's onboarding on the server")
        func debugReset() async throws {
            let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
            let lifecycle = makeLifecycle(probe: ScheduleProbe())
            let model = try makeModel(historyOnboarding: lifecycle, api: api)
            model.scenePhaseChanged(isActive: true)
            await model.bootstrap()
            try await eventually { model.siteHistoryStatus != nil }
            let actions = try #require(model.siteHistoryDebugActions)
            #expect(actions.scope.siteID == "site-a")

            await actions.reset()
            try await eventuallyAsync { await api.count("restart") == 1 }
            await actions.replayReveal()
            #expect(await api.count("restart") == 1)
            lifecycle.stop()
        }

        @Test("Ignoring the layout is a per-site Debug setting")
        func debugIgnoresLayout() throws {
            let defaults = try #require(UserDefaults(suiteName: "SiteHistoryDebug.\(UUID().uuidString)"))
            let scope = SolarForecastSiteScope(accountScopeID: "a", siteID: "s")
            #expect(!SiteHistoryDebugSettings.ignoresLayout(scope, defaults: defaults))
            SiteHistoryDebugSettings.setIgnoresLayout(true, scope: scope, at: .now, defaults: defaults)
            #expect(SiteHistoryDebugSettings.ignoresLayout(scope, defaults: defaults))
            #expect(!SiteHistoryDebugSettings.ignoresLayout(
                SolarForecastSiteScope(accountScopeID: "a", siteID: "other"), defaults: defaults))
        }
    #endif

    @Test("The demo has no lifecycle; its Solar System shows its offline setup")
    func demoHasNoLifecycle() async throws {
        #expect(try makeModel(historyOnboarding: makeLifecycle(probe: ScheduleProbe()), isDemo: true)
            .historyOnboarding == nil)
        let suite = "PWUsageAppModelHistoryOnboardingTests.demo.\(UUID().uuidString)"
        defer { DemoSession.tearDown(suiteName: suite) }
        let demo = DemoSession.makeModel(suiteName: suite)
        demo.scenePhaseChanged(isActive: true)
        await demo.bootstrap()
        try await eventually { demo.siteHistoryStatus != nil }
        #expect(demo.siteHistoryStatus?.hasUsableLayout == true)
        #expect(demo.siteHistoryStatus?.isRevealOwed == false)
    }
}
