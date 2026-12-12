import Combine
import Foundation
import PWUsageCore
import UserNotifications

@MainActor
final class DashboardCoordinator: ObservableObject {
    /// What asked for a refresh, for both endpoints. Every call site must state
    /// which one it is, because only an explicit request bypasses the
    /// elapsed-time cadences: both of the first two also skip the live cadence,
    /// not just the bill's. Only `.userGesture`, a person asking, also makes the
    /// server import today's history; the app asking for itself uses
    /// `.automaticRecovery`.
    enum RefreshTrigger {
        case userGesture, automaticRecovery, screenAppearance, scheduled

        var skipsCadence: Bool { self == .userGesture || self == .automaticRecovery }
    }

    static let liveInterval: TimeInterval = 5 * 60
    static let livePowerInterval: TimeInterval = 60
    static let summaryInterval: TimeInterval = 30 * 60
    static let billInterval: TimeInterval = 30 * 60
    /// Floor under appearance-driven bill refreshes, so opening the Load timing
    /// screen twice in a row does not bill twice but still feels fresh.
    static let billMinimumInterval: TimeInterval = 5 * 60
    /// With Solcast set up, the bill is fetched early once its energy data is this
    /// old, so Smart Shift's forecast comparison (which needs data under an hour
    /// old, or 30 minutes without grid history) doesn't pause between the 30-minute
    /// fetches or after the app returns.
    static let forecastEnergyDataRefreshAge: TimeInterval = 20 * 60
    static let planningContextLifetime: TimeInterval = 24 * 60 * 60

    @Published var selectedSiteID: String
    @Published var today = DashboardEndpointState<SiteTodayState>()
    @Published var power = DashboardEndpointState<MobileLivePowerResponse>()
    @Published var bill = DashboardEndpointState<MobileBillResponse>()
    @Published var tariffs = DashboardEndpointState<SiteTariffsTimelineResponse>()
    @Published var isForeground = false
    /// False from a raise, site switch or sign-in until that refresh finishes,
    /// successful or not, so a stale-data notice waits for it instead of flashing
    /// over cached readings that are about to be replaced.
    @Published var refreshSettled = false
    @Published var requiresSignIn = false
    @Published var requiresTeslaReconnect = false
    var requiresTeslaCommandReauthorization = false
    /// The dashboard presents one sheet at a time. Keeping that in a single
    /// published value means an external Battery Hold launch can clear whatever
    /// is on screen, so the root view's alert and loading overlay are not left
    /// stranded underneath a sheet that is still up.
    @Published var presentedSheet: DashboardSheet?
    @Published var batteryHold = BatteryHoldState()
    /// Told about confirmed hold state only; it can never change the hold.
    weak var batteryHoldActivityObserver: (any BatteryHoldActivityObserving)?
    @Published var evForecastState: EvForecastState = .unsupported
    @Published var evTrips: [EvSavedTrip] = []
    /// The `generatedAt` of the forecast whose trips have landed, so "no trips" is only claimed from real data.
    var evTripsLoadedFor: String?
    @Published var evCalendarError: String?
    @Published var evForecastRefreshFailed = false
    /// The latest plan end already answered with a fresh fetch, so a still-expired answer isn't asked for again.
    var evHandledExpiry: Date?
    /// The page asked for the forecast before the launch site check had passed; it is fetched once it does.
    var evForecastAwaitsSession = false
    @Published var evNotificationStatus: UNAuthorizationStatus = .notDetermined
    @Published var focusedEvVehicleJobID: String?
    @Published var solarForecastState: SolarForecastEnhancementState = .basic
    @Published var solarForecastConnection: SolarForecastConnectionState = .checking
    @Published var solarForecastUnavailableCause: SolarForecastUnavailableCause?
    /// This device could not write its forecast state. Not a cause: the forecast
    /// on screen is usable, so it must not claim to be unavailable.
    ///
    /// Re-derived on every path that reaches a refresh *result* — both refresh
    /// paths set it from the result, and set it back to `false` when they fall
    /// back to basic. The early returns that never reach a refresh (no store, no
    /// credential, no array selection) deliberately leave it alone, and that is
    /// inert rather than merely untidy: the overlay reads this only on the
    /// enhanced-and-ready branch, and every one of those returns sets the state to
    /// `.basic` or `.awaitingArraySelection`, which cannot reach it.
    @Published var solarForecastSaveFailure = false
    @Published var solarForecastUnavailableReason: SolarForecastUnavailableReason?
    @Published var loadPlanningContext: LoadTimingForecastEstimator.PlanningContext?
    /// The household pattern with grid history, published whether or not Solcast
    /// is connected, so Smart Shift can project banks from history alone.
    @Published var householdPattern: LoadTimingForecastEstimator.PlanningContext?
    /// Which provider's forecast is published, if any. Solcast connection state stays in
    /// `solarForecastConnection`; an automatic forecast never claims Solcast is ready.
    @Published var solarForecastSource: SolarForecastProviderID?
    /// The selected site's beta layout status, for settings and the forecast choice.
    @Published var solarLayoutStatus: MobileSolarLayoutResponse?
    /// The automatic provider's published forecast, already corrected.
    @Published var solarForecastPublication: SolarForecastPublication? {
        didSet {
            if solarForecastPublication != oldValue {
                siteStore?.storeSolarForecast(solarForecastPublication?.intervals ?? [], for: selectedSiteID)
            }
        }
    }
    @Published var solarForecastAttempt: SolarForecastPublicationAttempt?
    @Published var solarAnalysis: SolarAnalysisState = .pending
    var solarAnalysisStore = SolarAnalysisStore.shared
    var solarAnalysisTask: Task<Void, Never>?
    @Published var savings: SavingsState = .notReady(.noTimeline)
    @Published var savingsTimeline: SiteTariffsTimelineResponse? {
        didSet { if savingsTimeline != oldValue { updateTodayRateBands() } }
    }
    /// Today's 5-minute readings from the on-device history store; `nil` until stored or when the series is incomplete.
    @Published var todayFlowDay: EnergyFlowDay? {
        didSet {
            if todayFlowDay?.dayStart != oldValue?.dayStart { updateTodayRateBands() }
        }
    }
    /// Today's rate periods for the day chart's background; empty without a day or a rate plan.
    @Published var todayRateBands: [DayChartRateBand] = []

    var pollingTimerIsActive: Bool { timerTask != nil }
    var livePowerIsUnavailable: Bool { power.isUnavailable }
    var canFetchTariffs: Bool { api is any MobileTariffDataAPI }

    let api: any MobileDashboardDataAPI
    let planningAPI: (any MobileLoadPlanningDataAPI)?
    let accountScopeID: String?
    let forecastService: (any SolarForecastServing)?
    let history: SolarHistoryStore
    let records: any SolarLayoutRecordSource
    /// Where the solar setup is written. Nil in previews that only read.
    let solarSetup: ServerSolarLayoutRecords?
    let ratePlanTimelines: RatePlanTimelineStore
    let savingsModel: SavingsModel
    /// Brings recent solar history to the phone. Nil where the forecast is off (previews).
    let historySync: SolarHistorySync?
    var billingDay: Int = 1
    var historyEnabled = true
    var layoutInvalidated = false
    var activeSolarLayoutLookups = 0
    var isPerformingSolarLayoutLookup: Bool { activeSolarLayoutLookups > 0 }
    var visibleSolarSurfaces: Set<SolarForecastSurface> = []
    var solarSurfaceVisible: Bool { !visibleSolarSurfaces.isEmpty }
    @Published var forecastOperationPending = false
    /// Whether a forecast load has finished for the selected site, whatever its outcome.
    @Published var forecastLoadSettled = false
    var siteStore: SiteStore?
    var sessionVerified = true
    var canRequestAccountData: Bool { sessionVerified && !requiresSignIn }
    let now: () -> Date
    /// Monotonic time source for request cadence, kept separate from `now` so a device clock change
    /// can never move a retry window. Injected so tests can advance it without waiting out a real interval.
    let cadenceNow: () -> ContinuousClock.Instant
    let timerInterval: Duration?
    var sceneIsActive = false
    /// When the app last left the foreground: the readings were on screen until then.
    var leftForegroundAt: Date?
    var timerTask: Task<Void, Never>?
    /// Identity of the running timer loop, so an exiting loop clears only its own handle.
    var timerTaskToken: UUID?
    var todayTask: Task<Void, Never>?
    /// The refresh a raise, sign-in or site switch started, until it finishes (see `waitForPendingToday`).
    var raiseRefreshTask: Task<Void, Never>?
    /// Whether `todayTask` asked the server to import today's history (`force: true`).
    var todayTaskImportsHistory = false
    /// Counts Today requests sent, so a refresh can tell one landed while it waited.
    var todayRequestsSent = 0
    var manualRefreshCount = 0
    /// Waits before each read-only check on another request's import.
    var pendingHistoryCheckDelays: [Duration] = [.seconds(2), .seconds(3), .seconds(5)]
    var powerTask: Task<Void, Never>?
    /// Whether a selected screen shows live power. Not published: nothing draws from it.
    var livePowerIsVisible = true
    var billTask: Task<Void, Never>?
    var tariffsTask: Task<Void, Never>?
    var flowSyncTask: Task<Void, Never>?
    var siteGeneration = 0
    var forecastGeneration = 0
    var billSuccessGeneration = 0
    /// Counts bill launches so a refresh can tell whether another caller attempted the bill while it waited on live.
    var billAttempts = 0
    /// The local history generation available when the latest bill request began.
    var latestBillHistoryGeneration = 0
    var historyGeneration = 0
    var planningContextCache: [String: PlanningContextCacheEntry] = [:]
    var planningContextTasks: [String: PlanningContextTask] = [:]
    var evCalendarTask: Task<Bool, Never>?
    var evCalendarRequestToken = 0
    var evCalendarLastLoadedAt: Date?
    var evPlanStore = EvPlanStore.shared
    var evTripsRequest = EvTripsRequest()
    /// The launch site check failed and hasn't passed since, so a home switched to is failed too.
    var launchSiteCheckHasFailed = false
    /// Trip stops for the map: memory only, never saved or logged (Apple Maps terms).
    @Published var evMapStops: EvMapStops?
    var evMapStopsRequest = EvMapStopsRequest()
    var evChargeNotificationScheduler: EvChargeNotificationScheduler? = EvChargeNotificationScheduler()

    struct PlanningContextCacheEntry {
        let response: MobileLoadPlanningContextResponse
        let fetchedAt: Date
    }

    /// The result of a planning-context fetch, keeping the failure instead of
    /// collapsing it. `try?` here previously discarded the error, which made a
    /// rejected request indistinguishable from an unreachable one.
    struct PlanningContextFetchResult {
        let response: MobileLoadPlanningContextResponse?
        let error: (any Error)?
    }

    struct PlanningContextTask {
        let id: UUID
        let task: Task<PlanningContextFetchResult, Never>
    }

    init(
        siteID: String,
        api: any MobileDashboardDataAPI,
        planningAPI: (any MobileLoadPlanningDataAPI)? = nil,
        accountScopeID: String? = nil,
        now: @escaping () -> Date = Date.init,
        cadenceNow: @escaping () -> ContinuousClock.Instant = { ContinuousClock().now },
        timerInterval: Duration? = .seconds(30),
        siteStore: SiteStore? = nil,
        forecastService: (any SolarForecastServing)? = nil,
        history: SolarHistoryStore = .shared,
        records: any SolarLayoutRecordSource = ServerSolarLayoutRecords.shared,
        solarSetup: ServerSolarLayoutRecords? = .shared,
        ratePlanTimelines: RatePlanTimelineStore = .shared,
        historySync: SolarHistorySync? = nil
    ) {
        selectedSiteID = siteID
        self.api = api
        self.planningAPI = planningAPI
        self.accountScopeID = accountScopeID
        self.now = now
        self.cadenceNow = cadenceNow
        self.timerInterval = timerInterval
        self.siteStore = siteStore
        self.forecastService = forecastService
        self.history = history
        self.records = records
        self.solarSetup = solarSetup
        self.ratePlanTimelines = ratePlanTimelines
        self.savingsModel = SavingsModel(store: history)
        self.historySync = historySync
        configureHistorySync()
        if sessionVerified { siteStore?.selectWidgetSite(selectedSiteID) }
        restoreCachedReadings()
    }

    /// Stops the polling timer. That cancel is the only one with any effect: the
    /// timer loop captures `self` weakly, so it is the one task that can still be
    /// running when the last strong reference goes away. `liveTask`/`billTask`
    /// capture `self` strongly, so they keep the coordinator alive until they
    /// finish — by the time `deinit` runs they are already complete or nil and
    /// cancelling them would be a no-op. Dropping an in-flight authenticated
    /// response after sign-out is prevented by `authenticationInvalidated()`,
    /// which the app model calls explicitly; that, not this `deinit`, is what
    /// delivers the backstop.
    deinit {
        timerTask?.cancel()
        flowSyncTask?.cancel()
    }

    func scenePhaseChanged(isActive: Bool) {
        if isActive {
            sceneIsActive = true
            guard canRequestAccountData else { return }
            guard !isForeground else { return }
            isForeground = true
            refreshSettled = false
            // A glance at Control Center is not time away: age counts from when they left.
            holdStaleReadings(at: now(), seenUntil: leftForegroundAt)
            startTimer()
            startRaiseRefresh { [self] in
                guard isForeground else { return }
                await refreshPower(force: livePowerIsVisible)
                await refreshAll(trigger: .scheduled, revalidatingHistory: true)
            }
        } else {
            sceneIsActive = false
            if isForeground { leftForegroundAt = now() }
            isForeground = false
            batteryHold.isCurrent = false
            stopTimer()
            cancelLayoutRevalidation()
            if let currentPower = power.response {
                siteStore?.storePower(currentPower, at: power.lastSuccess ?? now())
            }
            siteStore?.persistSnapshot()
        }
    }

    /// Call after the app verifies both the session and authorized site access.
    func authenticationRestored() {
        guard !canRequestAccountData || requiresTeslaReconnect else { return }
        sessionVerified = true
        requiresSignIn = false
        siteStore?.selectWidgetSite(selectedSiteID)
        resumeAfterSiteCheck()
        today.cadence.reset()
        power.cadence.reset()
        bill.cadence.reset()
        tariffs.cadence.reset()
        guard sceneIsActive else { return }
        isForeground = true
        refreshSettled = false
        holdStaleReadings(at: now())
        startTimer()
        startRaiseRefresh { [self] in await refreshAll(trigger: .scheduled, revalidatingHistory: true) }
        if usesServerSolarAnalysis { Task { await refreshSolarAnalysis() } }
    }

    /// Invalidates all in-flight authenticated work before the app state is
    /// discarded: optional forecast work, plus any today, power, or bill request that is
    /// still on the wire. Without this a response that lands after sign-out
    /// repopulates a coordinator the user has already left.
    func authenticationInvalidated() {
        presentedSheet = nil
        siteStore?.selectWidgetSite(nil)
        sessionVerified = false
        forecastGeneration += 1
        siteGeneration += 1
        cancelInFlightRequests()
        refreshSettled = false
        batteryHold = BatteryHoldState()
        restoreEvPlan(loadSaved: false)
        launchSiteCheckHasFailed = false
        evCalendarError = nil
        evCalendarLastLoadedAt = nil
        focusedEvVehicleJobID = nil
        if let scheduler = evChargeNotificationScheduler {
            Task { await scheduler.clearAllPendingNotifications() }
        }
        today.response = nil
        today.isRestored = false
        power.reset()
        bill.response = nil
        bill.isRestored = false
        tariffs.response = nil
        tariffs.isRestored = false
        requiresSignIn = true
        resetForecastEnhancement(state: .basic, connection: .notConnected)
        householdPattern = nil
        forecastLoadSettled = false
        clearSolarLayoutState()
        historyEnabled = true
        layoutInvalidated = false
        historySync?.cancel()
        savingsModel.reset()
        solarAnalysis = .pending
        savings = .notReady(.noTimeline)
        savingsTimeline = nil
        todayFlowDay = nil
    }

    func selectSite(_ siteID: String) {
        guard siteID != selectedSiteID else { return }
        presentedSheet = nil
        selectedSiteID = siteID
        siteGeneration += 1
        forecastGeneration += 1
        cancelInFlightRequests()
        historySync?.cancel()
        refreshSettled = false
        batteryHold = BatteryHoldState()
        evCalendarError = nil
        evCalendarLastLoadedAt = nil
        focusedEvVehicleJobID = nil
        requiresTeslaReconnect = false
        requiresTeslaCommandReauthorization = false
        today.reset()
        power.reset()
        bill.reset()
        tariffs.reset()
        savingsTimeline = nil
        todayFlowDay = nil
        if let site = siteStore?.snapshot.sites.first(where: { $0.id == siteID }) {
            billingDay = site.billingDay
        }
        restoreCachedReadings()
        // Checking, not "not connected": the new site's setup is read next, and
        // until then the card waits rather than showing a forecast-free answer.
        resetForecastEnhancement(state: .basic, connection: .checking)
        clearSolarLayoutState()
        reapplyLaunchSiteCheckFailure()
        historyEnabled = true
        layoutInvalidated = false
        // The pattern belongs to the old site; connecting or disconnecting
        // Solcast leaves it in place.
        householdPattern = nil
        forecastLoadSettled = false
        savingsModel.reset()
        savings = .notReady(.noTimeline)
        // Last, so the resets above publish the old site's data while the widget still shows it.
        if canRequestAccountData { siteStore?.selectWidgetSite(siteID) }
        Task { await refreshTodayFlowDay() }
        guard isForeground, canRequestAccountData else { return }
        startRaiseRefresh { [self] in await refreshDue() }
        // The destination view isn't re-inserted on a site switch, so re-run the enhancement or it stays basic.
        Task { await loadTimingDetailAppeared(surface: nil) }
    }
}
