import Combine
import PWUsageCore
import SwiftUI

@MainActor
final class PWUsageAppModel: ObservableObject {
    enum ScreenState: Equatable {
        case bootstrapping
        case signedOut
        case signedIn
        case noSites
        case unavailable
    }

    @Published var screenState: ScreenState = .bootstrapping
    @Published var sites: [MobileSite] = []
    @Published var selectedSiteID: String?
    @Published var coordinator: DashboardCoordinator? {
        didSet { coordinator?.livePowerVisibilityChanged(selectedTab == .home) }
    }
    @Published var isSigningIn = false
    @Published var isSigningOut = false
    @Published var signInMessage: String?
    @Published var isSitePickerPresented = false
    /// Which sites the billing day prompt has already been put off for, this run. See `BillingDayPromptState`.
    @Published var billingDayPrompt = BillingDayPromptState()
    @Published var accountScopeID: String?
    /// The tab on screen. Only `selectTab` persists it; an external Battery Saver
    /// launch moves it for one visit, like the saved site.
    @Published var selectedTab: AppTab {
        didSet { coordinator?.livePowerVisibilityChanged(selectedTab == .home) }
    }
    /// The Settings tab's stack, so the history accessory can open Site History.
    @Published var settingsPath: [SettingsDestination] = []

    /// Builds the dashboard coordinator for a site. Injected so tests can control
    /// the polling cadence and the clock.
    typealias CoordinatorFactory = @MainActor (_ siteID: String, _ accountScopeID: String) -> DashboardCoordinator

    let authService: MobileAuthService
    let api: any PWUsageApplicationAPI
    let userDefaults: UserDefaults
    let cache: DashboardCache?
    /// Replaced on each external route (widget, Battery Saver control) so every
    /// tab rebuilds its stack, dropping old paths and tab-local modals.
    @Published var externalNavigationID: UUID?
    @Published var pendingBatteryHoldSiteID: String?
    @Published var batteryHoldNavigationMessage: String?
    let controlSiteStore: BatteryHoldControlSiteStore?
    let liveActivities: BatteryHoldActivityCoordinator?
    /// The throwaway sample-home model behind "Try the demo". See `DemoSession`.
    let isDemo: Bool
    /// The In Demo Mode sheet: the bar opens it, and so does anything that
    /// would leave the sample home (an external launch, an account action).
    @Published var isDemoSheetPresented = false
    var sessionVerified = false
    var hasBootstrapAttempted = false
    @Published var siteRequestCount = 0
    var isBatteryHoldNavigationLoading: Bool { pendingBatteryHoldSiteID != nil && siteRequestCount > 0 }
    let forecastService: (any SolarForecastServing)?
    let solarHistory: SolarHistoryStore
    /// The phone's own record store: still feeds on-device detection and iCloud until they go.
    let solarRecords: SolarLayoutRecordStore
    /// Every reader and writer of a site's solar setup goes through the server adapter.
    let solarSetup: ServerSolarLayoutRecords
    let solarRunner: SolarLayoutDetectionRunner?
    /// Backfills the selected site's history until a layout can be detected. Absent in the demo.
    let historyOnboarding: SiteHistoryOnboardingLifecycle?
    /// Simulated health model for Demo Mode so house shading, soiling and aging can be previewed.
    let demoSolarHealth: SolarHealthModel?
    var solarCloudSession: SolarCloudSession?
    var solarCloudStartup: Task<Void, Never>?
    /// Sends each site's solar setup to the server once. Absent in the demo, which never uploads.
    let solarMigration: SolarSetupMigration?
    var solarMigrationTask: Task<Void, Never>?
    private var solarCloudRecordsWaitID: UUID?
    /// While iCloud starts (at most a few seconds), a site without a home location may only be
    /// waiting for its record: signing in again gives the phone a new account scope, and iCloud
    /// brings that scope its layout and location a moment later.
    @Published private(set) var awaitsSolarCloudRecords = false
    let solarCloudSync: SolarLayoutCloudSync
    let solarSessionCleanup: SolarSessionCleanup
    let coordinatorFactory: CoordinatorFactory
    let shadowDedup = BillShadowDedupTracker()
    var coordinatorAuthSubscription: AnyCancellable?
    var sceneIsActive = false

    /// Identifies the attempt that owns the published site state. Every path that
    /// publishes sites claims one, and a superseded attempt discards its own result
    /// rather than overwriting a newer one. See `installAuthorizedSites`.
    var siteInstallGeneration = 0

    init(
        configuration: AppConfiguration,
        api: any PWUsageApplicationAPI,
        now: @escaping () -> Date = Date.init,
        cadenceNow: @escaping () -> ContinuousClock.Instant = { ContinuousClock().now },
        userDefaults: UserDefaults = .standard,
        forecastService: (any SolarForecastServing)? = nil,
        coordinatorFactory: CoordinatorFactory? = nil,
        cache: DashboardCache? = nil,
        authService: MobileAuthService? = nil,
        controlSiteStore: BatteryHoldControlSiteStore? = nil,
        liveActivities: BatteryHoldActivityCoordinator? = nil,
        solarHistory: SolarHistoryStore = .shared,
        solarRecords: SolarLayoutRecordStore = .shared,
        solarSetup: ServerSolarLayoutRecords = .shared,
        solarRunner: SolarLayoutDetectionRunner? = nil,
        historyOnboarding: SiteHistoryOnboardingLifecycle? = nil,
        demoSolarHealth: SolarHealthModel? = nil,
        solarCloudSync: SolarLayoutCloudSync = .shared,
        solarUploadLedger: SolarSetupUploadLedger = .shared,
        sessionCleanup: SolarSessionCleanup? = nil,
        isDemo: Bool = false
    ) {
        self.isDemo = isDemo
        solarMigration = isDemo ? nil : SolarSetupMigration(
            api: api, records: solarRecords, cloud: solarCloudSync, setup: solarSetup, ledger: solarUploadLedger
        )
        self.controlSiteStore = controlSiteStore
        self.liveActivities = liveActivities
        self.api = api
        self.userDefaults = userDefaults
        self.cache = cache
        self.forecastService = forecastService
        self.solarHistory = solarHistory
        self.solarRecords = solarRecords
        self.solarSetup = solarSetup
        self.solarCloudSync = solarCloudSync
        let runner = solarRunner ?? (forecastService != nil ? SolarLayoutDetectionRunner(
            history: solarHistory, records: solarRecords, api: api
        ) : nil)
        self.solarRunner = runner
        self.historyOnboarding = isDemo ? nil : historyOnboarding
        self.demoSolarHealth = isDemo ? demoSolarHealth : nil
        selectedTab = userDefaults.string(forKey: Self.selectedTabDefaultsKey).flatMap(AppTab.init(rawValue:)) ?? .home
        let billPricingMode = BillPricingMode(configuration: configuration, defaults: userDefaults)
        self.coordinatorFactory = coordinatorFactory ?? Self.makeDefaultCoordinatorFactory(
            DefaultCoordinatorDependencies(
                api: api,
                now: now,
                cadenceNow: cadenceNow,
                forecastService: forecastService,
                solarHistory: solarHistory,
                solarSetup: solarSetup,
                runner: runner,
                billPricingMode: billPricingMode,
                shadowDedup: shadowDedup
            )
        )
        var cleanup = sessionCleanup ?? SolarSessionCleanup(
            service: forecastService,
            historyStore: solarHistory, layoutRecordStore: solarRecords, serverRecords: solarSetup,
            cloudSync: solarCloudSync, uploadLedger: solarUploadLedger
        )
        cleanup.cloudSync = solarCloudSync
        solarSessionCleanup = cleanup
        self.authService = authService ?? MobileAuthService(
            configuration: configuration, api: api, forecastCleanup: cleanup
        )
        wireCloudSyncListener(solarCloudSync, runner: runner)
        restoreCachedSession()
    }

    /// Retries until a terminal state is reached. The `.task` that drives this is
    /// cancelled when the view disappears, which can land inside
    /// `installAuthorizedSites` and leave the screen on the spinner, so a
    /// latch set on entry would strand it with no way back. A generation token
    /// instead: a retry is free to run alongside the attempt it supersedes, and
    /// the older one cannot publish.
    func bootstrap() async {
        hasBootstrapAttempted = true
        guard canBootstrap else { return }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        do {
            let availableSites = try await api.fetchSites()
            await installAuthorizedSites(availableSites, generation: generation)
        } catch {
            await handleBootstrapError(error, generation: generation)
        }
    }

    /// A verified signed-in session is already loaded; only the transient states retry.
    private var canBootstrap: Bool {
        switch screenState {
        case .signedIn: !sessionVerified
        case .signedOut, .unavailable: false
        case .bootstrapping, .noSites: true
        }
    }

    private func handleBootstrapError(_ error: any Error, generation: Int) async {
        guard generation == siteInstallGeneration else { return }
        if let apiError = error as? PWUsageAPIError, apiError == .signInRequired {
            let message = pendingBatteryHoldSiteID != nil ? "Your session expired. Sign in to continue." : nil
            await invalidateSession(message: message)
            return
        }
        if coordinator == nil { screenState = .unavailable }
        if pendingBatteryHoldSiteID != nil {
            batteryHoldNavigationMessage =
                "Could not verify this control’s site. Check your connection and try again."
        }
    }

    func scenePhaseChanged(isActive: Bool) {
        sceneIsActive = isActive
        defer { updateHistoryOnboarding() }
        if sessionVerified {
            coordinator?.scenePhaseChanged(isActive: isActive)
            guard isActive else { return }
            liveActivities?.reconcileInBackground()
            // Whatever left synchronization offline (iCloud signed out or switched, an
            // account lookup failure), foregrounding an authorized session retries it.
            // A running engine makes this a no-op.
            startSolarCloudSync()
            if selectedSiteNeedsBillingDay { Task { await refreshBillingDays() } }
        } else if isActive, hasBootstrapAttempted, coordinator != nil, siteRequestCount == 0 {
            Task { await reloadSitesAfterSignIn() }
        }
    }

    func signIn() async {
        if isDemo { return presentDemoSheet() }
        guard !isSigningIn, !isSigningOut else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        do {
            try await authService.signIn()
            let availableSites = try await api.fetchSites()
            await installAuthorizedSites(availableSites, generation: generation)
        } catch let error as PWUsageAPIError {
            guard generation == siteInstallGeneration else { return }
            if error == .signInRequired {
                await invalidateSession(message: "Sign-in expired. Try again.")
            } else if authService.isAuthenticated {
                screenState = .unavailable
                signInMessage =
                    "You’re signed in, but pwusage could not load your sites. Check your connection and try again."
            } else {
                screenState = .signedOut
                signInMessage = "Could not complete sign-in. Try again."
            }
        } catch let error as MobileAuthService.AuthError {
            screenState = .signedOut
            signInMessage = Self.signInMessage(for: error)
        } catch {
            screenState = .signedOut
            signInMessage = "Could not connect to pwusage. Try again."
        }
    }

    static func signInMessage(for error: MobileAuthService.AuthError) -> String? {
        switch error {
        case .cancelled: nil
        case .noSites:
            "Tesla sign-in worked, but this account has no Powerwall access. "
                + "If someone removed your access in Tesla, ask them to add you again."
        default: "Could not complete sign-in. Try again."
        }
    }

    /// Reauthorization is optional while the dashboard session is still valid.
    /// Only an authorized API rejecting that session should send the user out.
    func reconnectTesla() async {
        if isDemo { return presentDemoSheet() }
        guard screenState == .signedIn, !isSigningIn else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        let wasAuthenticated = authService.isAuthenticated
        do {
            try await authService.signIn()
        } catch {
            guard generation == siteInstallGeneration else { return }
            // A failed handoff exchange clears the service's local auth flag,
            // even though it does not clear the existing dashboard cookie.
            if wasAuthenticated { authService.restoreAuthenticatedSession() }
            signInMessage = (error as? MobileAuthService.AuthError) == .cancelled
                ? nil : "Could not reconnect Tesla. Try again."
            return
        }
        guard generation == siteInstallGeneration else { return }
        coordinator?.requiresTeslaCommandReauthorization = false
        if let accountScopeID {
            await historyOnboarding?.resumePaused(accountScopeID: accountScopeID, reason: .reconnectTesla)
        }
        await reloadSitesAfterSignIn()
        // Only a fresh reading clears the reconnect screen. Stay "Connecting…" until it
        // lands, or the screen offers its button again after the auth sheet closes.
        // The app is asking, not the person: recovery joins the restored poll and imports no history.
        if let coordinator, coordinator.requiresTeslaReconnect, coordinator.canRequestAccountData {
            await coordinator.refreshAll(trigger: .automaticRecovery)
        }
    }

    func reloadSitesAfterSignIn() async {
        if pendingBatteryHoldSiteID != nil { batteryHoldNavigationMessage = nil }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        do {
            let availableSites = try await api.fetchSites()
            await installAuthorizedSites(availableSites, generation: generation)
        } catch let error as PWUsageAPIError where error == .signInRequired {
            guard generation == siteInstallGeneration else { return }
            await invalidateSession(message: "Your session expired. Sign in to continue.")
        } catch {
            guard generation == siteInstallGeneration else { return }
            if coordinator == nil { screenState = authService.isAuthenticated ? .unavailable : .signedOut }
            if pendingBatteryHoldSiteID != nil {
                batteryHoldNavigationMessage =
                    "Could not verify this control’s site. Check your connection and try again."
            }
        }
    }

    private func restoreCachedSession() {
        guard let cachedSites = cache?.snapshot.sites, !cachedSites.isEmpty else { return }
        sites = cachedSites
        let savedID = userDefaults.string(forKey: Self.selectedSiteDefaultsKey)
        let chosen = cachedSites.first(where: { $0.id == savedID }) ?? cachedSites[0]
        selectedSiteID = chosen.id
        installCoordinator(siteID: chosen.id, accountScopeID: ensureAccountScopeID())
        screenState = .signedIn
        startSolarCloudSync()
    }

    /// Optional and never awaited by session publication.
    func startSolarCloudSync() {
        guard solarCloudStartup == nil, let accountScopeID else { return }
        let session = adoptSolarCloudSession(accountScopeID: accountScopeID)
        let sync = solarCloudSync
        let wait = UUID()
        solarCloudRecordsWaitID = wait
        awaitsSolarCloudRecords = true
        solarCloudStartup = Task { [weak self] in
            await sync.start(session: session)
            self?.endSolarCloudRecordsWait(wait)
            guard !Task.isCancelled else { return }
            self?.solarCloudStartup = nil
        }
        // CKSyncEngine may keep retrying a fetch, so the wait ends on its own; it never awaits
        // the start, which may not return for a long time.
        let delay = solarCloudRecordsWait
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            self?.endSolarCloudRecordsWait(wait)
        }
    }

    /// Only the newest start's wait clears the flag.
    private func endSolarCloudRecordsWait(_ wait: UUID) {
        guard solarCloudRecordsWaitID == wait else { return }
        awaitsSolarCloudRecords = false
    }

    /// How long a missing location waits for iCloud to bring one (adjustable for tests).
    var solarCloudRecordsWait: TimeInterval = 5

    private func wireCloudSyncListener(
        _ cloudSync: SolarLayoutCloudSync, runner: SolarLayoutDetectionRunner?
    ) {
        guard runner != nil else { return }
        Task { [weak self] in
            await cloudSync.setOnRemoteRecordApplied { [weak self] scope, session in
                Task { @MainActor [weak self] in
                    await self?.solarLayoutRecordChanged(scope, from: session)
                }
            }
        }
    }

    /// A callback queued before sign-out must not start account work afterwards.
    func solarLayoutRecordChanged(_ scope: SolarForecastSiteScope, from session: SolarCloudSession) async {
        guard session.isValid, session === solarCloudSession else { return }
        let activeScope = coordinator?.solarScope
            ?? BackgroundSolarLayoutDetection.defaultScope(userDefaults: userDefaults)
        guard scope == activeScope else { return }
        await historyOnboarding?.resumeAfterLocationChange(scope: scope)
        await historyOnboarding?.refreshStatus()
        // Session or selection may have changed while the stores were read.
        guard session.isValid, session === solarCloudSession else { return }
        let currentScope = coordinator?.solarScope
            ?? BackgroundSolarLayoutDetection.defaultScope(userDefaults: userDefaults)
        guard scope == currentScope else { return }
        updateHistoryOnboarding()
        solarRunner?.onRecordChanged?(scope)
    }
}
