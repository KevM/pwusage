import Foundation
import Observation
import PWUsageCore

/// Hosts the user-started load of older history and Solar Health for the selected site. The server
/// runs onboarding now (spec section 6); this no longer does, in the foreground or the background.
/// Leaving the foreground suspends the older-history walk and asks iOS for a background opportunity
/// to continue it; iOS may never grant one, so every foreground activation picks it up again.
@MainActor
@Observable
final class SiteHistoryOnboardingLifecycle {
    /// Slices per background opportunity (about two months); expiration may end it sooner.
    static let backgroundSlices = 20

    /// Whether the site can provide solar history; may sync history to find out.
    private let isHistoryEnabled: @MainActor (SolarForecastSiteScope) async -> Bool
    private let scheduleBackground: @MainActor (Date?) -> Void
    /// The user-started load of older history. It follows the selected site in the foreground and
    /// has the background task to itself.
    let deepHistory: SiteDeepHistoryModel?
    let solarHealth: SolarHealthModel?
    /// Whether the app is in the foreground, so a late `deactivate` asks iOS for nothing.
    @ObservationIgnored private var isForeground = false
    /// A background opportunity's run, so sign-out can stop it too.
    @ObservationIgnored private var background: Task<Void, Never>?
    /// Moved by `stop()`, so work that started in an earlier session asks for no more time.
    @ObservationIgnored private var session = 0
    /// The scope the next background opportunity is for.
    private(set) var lastScope: SolarForecastSiteScope?

    init(
        deepHistory: SiteDeepHistoryModel? = nil,
        solarHealth: SolarHealthModel? = nil,
        isHistoryEnabled: @escaping @MainActor (SolarForecastSiteScope) async -> Bool,
        scheduleBackground: @escaping @MainActor (Date?) -> Void
    ) {
        self.deepHistory = deepHistory
        self.solarHealth = solarHealth
        self.isHistoryEnabled = isHistoryEnabled
        self.scheduleBackground = scheduleBackground
        deepHistory?.onHistoryLoaded = { [weak self] scope in
            guard let self, scope == lastScope else { return }
            self.solarHealth?.reload()
        }
    }

    /// Reruns Solar Health when the server's layout for the selected site changes (a new body arrived).
    func layoutChanged(scope changed: SolarForecastSiteScope) {
        guard changed == lastScope else { return }
        solarHealth?.reload()
    }

    /// Follows `records` for the life of the app; the lifecycle is held weakly.
    func observeLayoutChanges(of records: ServerSolarLayoutRecords) async {
        await records.addOnChange { [weak self] scope in
            Task { @MainActor [weak self] in self?.layoutChanged(scope: scope) }
        }
    }

    /// The selected site in the foreground: older history and Solar Health follow it.
    func activate(scope: SolarForecastSiteScope) {
        isForeground = true
        if lastScope != scope { lastScope = scope }
        Task { await deepHistory?.activate(scope: scope) }
        solarHealth?.activate(scope: scope)
    }

    /// Leaving the foreground: suspend, and offer iOS the next opportunity for the last scope.
    func deactivate() async {
        isForeground = false
        await deepHistory?.suspend()
        guard let lastScope else { return }
        let next = await nextOpportunity(scope: lastScope)
        // Activated again while the saved state was read: the foreground owns the walk.
        guard !isForeground else { return }
        scheduleBackground(next)
    }

    /// Sign-out or a lost session: no work, and no background request, for anyone.
    func stop() {
        isForeground = false
        background?.cancel()
        background = nil
        session += 1
        deepHistory?.end()
        solarHealth?.end()
        lastScope = nil
        scheduleBackground(nil)
    }

    /// Forget a site's older-history walk and Solar Health on this device.
    func forget(scope: SolarForecastSiteScope) async {
        await deepHistory?.forget(scope: scope)
        await solarHealth?.forget(scope: scope)
    }

    /// After the action a pause asked for (reconnecting Tesla, signing in) succeeds.
    func resumePaused(accountScopeID: String, reason: SiteHistoryOnboarding.PauseReason) async {
        await deepHistory?.resumePaused(accountScopeID: accountScopeID, reason: reason)
    }

    /// One background opportunity: a bounded run of the older-history walk, then when to ask again.
    func runInBackground(scope: SolarForecastSiteScope, maxSlices: Int = backgroundSlices) async -> Date? {
        lastScope = scope
        let session = session
        guard await isHistoryEnabled(scope), !Task.isCancelled, session == self.session else { return nil }
        let run = Task { _ = await deepHistory?.runInBackground(scope: scope, maxSlices: maxSlices) }
        background = run
        await withTaskCancellationHandler { await run.value } onCancel: { run.cancel() }
        if background == run { background = nil }
        guard session == self.session else { return nil }
        return await nextOpportunity(scope: scope)
    }

    /// The earliest the older-history walk could make progress, from its saved state: nil once it is
    /// paused, finished or not started.
    func nextOpportunity(scope: SolarForecastSiteScope) async -> Date? {
        await deepHistory?.nextOpportunity(scope: scope)
    }

    /// The app's lifecycle over the shared stores, the layout runner and `api`. Solar Health reads the
    /// server's layout through `layout`; the older-history walk still uses the on-device `records`.
    static func live(
        api: any MobileSolarHistoryFillAPI, runner: SolarLayoutDetectionRunner,
        history: SolarHistoryStore = .shared, records: SolarLayoutRecordStore = .shared,
        layout: ServerSolarLayoutRecords = .shared
    ) -> SiteHistoryOnboardingLifecycle {
        let environment = LiveSiteHistoryOnboardingEnvironment(
            api: api, history: history, records: records, runner: runner)
        let lifecycle = SiteHistoryOnboardingLifecycle(
            deepHistory: SiteDeepHistoryModel(deepHistory: SiteDeepHistory(environment: environment)),
            solarHealth: SolarHealthModel(history: history, records: layout),
            isHistoryEnabled: { await environment.isHistoryEnabled(scope: $0) },
            scheduleBackground: { BackgroundSiteHistoryOnboarding.schedule(earliest: $0) }
        )
        Task { await lifecycle.observeLayoutChanges(of: layout) }
        return lifecycle
    }
}
