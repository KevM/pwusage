import Foundation
import PWUsageCore

/// Builds the demo's model: signed in on the sample home, answered by
/// `DemoAPI`, with its own defaults suite and a temporary folder for the cache
/// and solar stores. Nothing it touches is the real app's, so the real model,
/// the Control Center site store and standard defaults are left exactly as
/// they were.
///
/// Two callers: "Try the demo" on the sign-in screen, and the DEBUG App Store
/// screenshot run, so the listing shows what reviewers see.
enum DemoSession {
    static let defaultsSuiteName = "pwusage.demo"
    static let accountScopeID = "demo-account"

    /// Every session's files live under this folder, so tearing down removes
    /// them all.
    static func folder(suiteName: String = defaultsSuiteName) -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent(suiteName, isDirectory: true)
    }

    /// A fresh demo, whatever an earlier one left behind.
    @MainActor
    static func makeModel(
        suiteName: String = defaultsSuiteName,
        timerInterval: Duration? = .seconds(30),
        isDemo: Bool = true
    ) -> PWUsageAppModel {
        let api = DemoAPI()
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defaults.removePersistentDomain(forName: suiteName)
        defaults.set(AppTab.home.rawValue, forKey: PWUsageAppModel.selectedTabDefaultsKey)
        // The demo's solar stores are keyed to this account, so the model must use it too.
        defaults.set(accountScopeID, forKey: PWUsageAppModel.accountScopeDefaultsKey)
        let folder = folder(suiteName: suiteName).appendingPathComponent(UUID().uuidString, isDirectory: true)
        let siteStore = SiteStore(fileURL: folder.appendingPathComponent("site-store.json"))
        siteStore.storeSites([DemoFixtures.site])
        let solar = Solar(folder: folder)
        let demoProvider = DemoForecastStore()
        let forecastService = SolarForecastService(
            providers: [demoProvider],
            policy: SolarForecastSelectionPolicy(automaticProviderID: .openMeteo),
            history: SolarForecastHistory(file: MemorySolarForecastFile())
        )
        let historySync = SolarHistorySync(history: solar.history, api: api)
        let demoSolarHealth: SolarHealthModel? = isDemo
            ? DemoSolarHealth.makeModel(records: solar.setup, defaults: defaults, folder: folder)
            : nil
        demoSolarHealth?.activate(
            scope: SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: DemoFixtures.site.id))
        return PWUsageAppModel(
            configuration: configuration,
            api: api,
            userDefaults: defaults,
            forecastService: forecastService,
            coordinatorFactory: { [solar, historySync] siteID, _ in
                let coordinator = DashboardCoordinator(
                    siteID: siteID, api: api, planningAPI: api,
                    accountScopeID: accountScopeID, timerInterval: timerInterval,
                    forecastService: forecastService,
                    history: solar.history, records: solar.setup, solarSetup: solar.setup,
                    ratePlanTimelines: solar.ratePlanTimelines,
                    historySync: historySync
                    // The bill stays the demo's scripted one; flow history still syncs for savings.
                )
                // The sample cars' plan stays in the session's folder and never schedules a reminder on this phone.
                coordinator.evPlanStore = EvPlanStore(directory: folder.appendingPathComponent("EvPlans"))
                coordinator.evChargeNotificationScheduler = nil
                return coordinator
            },
            siteStore: siteStore,
            controlSiteStore: nil,
            liveActivities: nil,
            solarHistory: solar.history,
            solarSetup: solar.setup,
            historySync: historySync,
            demoSolarHealth: demoSolarHealth,
            isDemo: isDemo
        )
    }

    /// Removes everything any demo session wrote, so a relaunch finds nothing.
    static func tearDown(suiteName: String = defaultsSuiteName) {
        UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName)
        try? FileManager.default.removeItem(at: folder(suiteName: suiteName))
    }

    /// The API is never reached, but the auth service needs a configuration.
    private static var configuration: AppConfiguration {
        AppConfiguration.demo
    }

    /// Solar stores in the session's own folder.
    private struct Solar {
        let history: SolarHistoryStore
        /// The demo's server-shaped setup: seeded from the bundled fixture, with no API to reach.
        let setup: ServerSolarLayoutRecords
        let ratePlanTimelines: RatePlanTimelineStore

        init(folder: URL) {
            history = SolarHistoryStore(directory: folder.appendingPathComponent("SolarHistory"))
            ratePlanTimelines = RatePlanTimelineStore(
                directory: folder.appendingPathComponent("RatePlanTimeline")
            )
            setup = Self.makeSetup(folder: folder)
        }

        /// The bundled `solar-system` body for the sample home, edited in memory: no network.
        private static func makeSetup(folder: URL) -> ServerSolarLayoutRecords {
            let scope = SolarForecastSiteScope(
                accountScopeID: DemoSession.accountScopeID, siteID: DemoFixtures.site.id)
            let api = DemoSolarSetupAPI()
            return DemoSolarSetup.records(
                seed: DemoSolarSetupAPI.bundledData(), scope: scope,
                directory: folder.appendingPathComponent("ServerSolarSystem"), api: api)
        }
    }
}
