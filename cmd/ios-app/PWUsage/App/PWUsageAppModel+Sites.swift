import Combine
import Foundation
import PWUsageCore
import SwiftUI

extension PWUsageAppModel {
    /// Claims ownership of the published site state, superseding any attempt that has
    /// not finished. A retry is deliberately *not* blocked on the attempt it replaces —
    /// §3.2 requires it to run to completion while the older attempt is still parked —
    /// so the guard is on publishing, not on entry.
    func claimSiteInstall() -> Int {
        siteInstallGeneration += 1
        return siteInstallGeneration
    }

    /// Publishes `availableSites`, unless `generation` has been superseded.
    ///
    /// Two attempts can be in flight at once — the root `.task` is cancelled on
    /// disappear, but an API or actor call that ignores cancellation keeps running,
    /// and the re-appearing `.task` starts a second one — so the losing attempt
    /// reaches this function too. A single check on entry is therefore not enough:
    /// a loser that is already inside when the winner starts publishing resumes
    /// *after* the winner and overwrites the selected site and the coordinator.
    /// The generation is compared again after the `await` for that reason.
    ///
    /// The pre-`await` writes are deliberately left unguarded. §3.2 requires
    /// `sites` to be populated while the state is still `.bootstrapping`, because
    /// that is what makes the screen retryable rather than a permanent spinner;
    /// a superseded attempt reaching them has already lost a race the newer
    /// attempt wins again immediately afterwards.
    func installAuthorizedSites(_ availableSites: [MobileSite], generation: Int) async {
        guard generation == siteInstallGeneration else { return }
        sites = availableSites
        authService.restoreAuthenticatedSession()
        let accountScopeID = ensureAccountScopeID()
        await activateSolarCloudSession(accountScopeID: accountScopeID, generation: generation)
        guard generation == siteInstallGeneration else { return }
        await forecastService?.activateAccountScope(accountScopeID)
        guard generation == siteInstallGeneration else { return }
        // An authorized site list is the sign-in a paused job was waiting for.
        await historyOnboarding?.resumePaused(accountScopeID: accountScopeID, reason: .signIn)
        guard generation == siteInstallGeneration else { return }
        cache?.storeSites(availableSites)
        sessionVerified = true
        startSolarCloudSync()
        startSolarMigration(accountScopeID: accountScopeID, siteIDs: availableSites.map(\.id))
        controlSiteStore?.save(availableSites.map { BatteryHoldControlSite(id: $0.id, name: $0.name) })
        liveActivities?.sitesAuthorized(availableSites)
        guard !availableSites.isEmpty else {
            resolveBatteryHoldNavigation()
            coordinatorAuthSubscription = nil
            coordinator?.authenticationInvalidated()
            coordinator?.scenePhaseChanged(isActive: false)
            coordinator = nil
            selectedSiteID = nil
            screenState = .noSites
            updateHistoryOnboarding()
            return
        }

        // The saved default belongs to the user and only `selectSite` changes it.
        // A control launch moves the dashboard for this visit, and an ordinary
        // reload keeps whatever is already on screen, so neither rewrites it.
        let savedID = userDefaults.string(forKey: Self.selectedSiteDefaultsKey)
        let defaultSite = availableSites.first(where: { $0.id == savedID }) ?? availableSites[0]
        let chosen = availableSites.first(where: { $0.id == pendingBatteryHoldSiteID })
            ?? availableSites.first(where: { $0.id == selectedSiteID })
            ?? defaultSite
        selectedSiteID = chosen.id
        userDefaults.set(defaultSite.id, forKey: Self.selectedSiteDefaultsKey)

        if let coordinator, coordinator.selectedSiteID == chosen.id {
            coordinator.authenticationRestored()
            coordinator.scenePhaseChanged(isActive: sceneIsActive)
        } else {
            coordinatorAuthSubscription = nil
            coordinator?.authenticationInvalidated()
            coordinator?.scenePhaseChanged(isActive: false)
            installCoordinator(siteID: chosen.id, accountScopeID: accountScopeID)
            coordinator?.scenePhaseChanged(isActive: sceneIsActive)
        }
        screenState = .signedIn
        resolveBatteryHoldNavigation()
        updateHistoryOnboarding()
    }

    /// From the banner; `focusingLocation` opens straight into the home location step.
    func openSolarSystem(focusingLocation: Bool = false) {
        selectTab(.settings)
        settingsPath = [.solarSystem(.root(startsAtLocation: focusingLocation))]
    }

    /// Solar System is the visible screen, where the banner would only repeat it.
    var isShowingSolarSystem: Bool {
        guard selectedTab == .settings, case .solarSystem? = settingsPath.last else { return false }
        return true
    }

    /// Waits only for local cleanup of a previous session, never for iCloud. A failed
    /// cleanup is retried once here. If it fails again, the dashboard still publishes but
    /// solar layout synchronization stays closed (its writes are rejected) until a later
    /// authorization retries the cleanup.
    func activateSolarCloudSession(accountScopeID: String, generation: Int) async {
        let activation = await solarCloudSync.activate(adoptSolarCloudSession(accountScopeID: accountScopeID))
        guard activation == .cleanupRequired else { return }
        if (try? await solarSessionCleanup.signOut()) != nil,
           await solarCloudSync.activate(adoptSolarCloudSession(accountScopeID: accountScopeID)) == .active {
            return
        }
        if generation == siteInstallGeneration {
            signInMessage = "Could not clear local solar forecast data. Try again."
        }
    }

    /// Sends every site's solar setup to the server once, after iCloud's one read has had its chance.
    /// Only the newest authorized site list runs; sign-out cancels it between sites.
    func startSolarMigration(accountScopeID: String, siteIDs: [String]) {
        guard let solarMigration else { return }
        // The superseded run stops between sites; the new one starts only once it has.
        let superseded = solarMigrationTask
        superseded?.cancel()
        solarMigrationTask = Task {
            await superseded?.value
            await solarMigration.run(accountScopeID: accountScopeID, siteIDs: siteIDs)
        }
    }

    /// Cached-to-verified restoration and repeated authorization keep one session.
    func adoptSolarCloudSession(accountScopeID: String) -> SolarCloudSession {
        if let session = solarCloudSession, session.isValid, session.accountScopeID == accountScopeID {
            return session
        }
        let session = solarCloudSync.issueSession(accountScopeID: accountScopeID)
        solarCloudSession = session
        return session
    }

    func installCoordinator(siteID: String, accountScopeID: String) {
        let nextCoordinator = coordinatorFactory(siteID, accountScopeID)
        if let site = sites.first(where: { $0.id == siteID }) {
            nextCoordinator.billingDay = site.billingDay
        }
        nextCoordinator.restoreLaunchCache(cache, sessionVerified: sessionVerified)
        nextCoordinator.batteryHoldActivityObserver = liveActivities
        coordinator = nextCoordinator
        coordinatorAuthSubscription = nextCoordinator.$requiresSignIn
            .removeDuplicates()
            .sink { [weak self] required in
                guard required else { return }
                Task { @MainActor in await self?.sessionExpired() }
            }
    }

    static let selectedSiteDefaultsKey = "pwusage.selectedSiteID"
    nonisolated static let accountScopeDefaultsKey = "pwusage.localAccountScopeID"
    static let selectedTabDefaultsKey = "pwusage.selectedTab"

    /// The next session starts on Home, not on whatever tab this one ended on.
    func clearSelectedTab() {
        selectedTab = .home
        settingsPath = []
        userDefaults.removeObject(forKey: Self.selectedTabDefaultsKey)
    }

    struct DefaultCoordinatorDependencies {
        let api: any PWUsageApplicationAPI
        let now: () -> Date
        let cadenceNow: () -> ContinuousClock.Instant
        let forecastService: (any SolarForecastServing)?
        let solarHistory: SolarHistoryStore
        let solarSetup: ServerSolarLayoutRecords
        let runner: SolarLayoutDetectionRunner?
        let billPricingMode: BillPricingMode
        let shadowDedup: BillShadowDedupTracker
    }

    static func makeDefaultCoordinatorFactory(
        _ deps: DefaultCoordinatorDependencies
    ) -> CoordinatorFactory {
        { siteID, accountScopeID in
            DashboardCoordinator(
                siteID: siteID,
                api: deps.api,
                planningAPI: deps.api,
                accountScopeID: accountScopeID,
                now: deps.now,
                cadenceNow: deps.cadenceNow,
                forecastService: deps.forecastService,
                history: deps.solarHistory,
                records: deps.solarSetup,
                solarSetup: deps.solarSetup,
                runner: deps.runner,
                billPricingMode: deps.billPricingMode,
                shadowDedup: deps.shadowDedup
            )
        }
    }

    func ensureAccountScopeID() -> String {
        if let existing = userDefaults.string(forKey: Self.accountScopeDefaultsKey), !existing.isEmpty {
            accountScopeID = existing
            return existing
        }
        let created = UUID().uuidString.lowercased()
        userDefaults.set(created, forKey: Self.accountScopeDefaultsKey)
        accountScopeID = created
        return created
    }

    func clearAccountScopeID() async {
        accountScopeID = nil
        userDefaults.removeObject(forKey: Self.accountScopeDefaultsKey)
        await forecastService?.activateAccountScope(nil)
    }
}
