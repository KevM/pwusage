import Foundation
import Observation
import PWUsageCore

/// Hosts the user-started load of older history and Solar Health for the selected site, in the
/// foreground only. The server runs onboarding and finds the layout (spec section 6); nothing here
/// does either, and nothing asks iOS for background time.
@MainActor
@Observable
final class SiteHistoryLifecycle {
    /// The user-started load of older history. It follows the selected site.
    let deepHistory: SiteDeepHistoryModel?
    let solarHealth: SolarHealthModel?
    /// The selected site while the app is in the foreground.
    private(set) var lastScope: SolarForecastSiteScope?

    init(deepHistory: SiteDeepHistoryModel? = nil, solarHealth: SolarHealthModel? = nil) {
        self.deepHistory = deepHistory
        self.solarHealth = solarHealth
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
        if lastScope != scope { lastScope = scope }
        Task { await deepHistory?.activate(scope: scope) }
        solarHealth?.activate(scope: scope)
    }

    /// Leaving the foreground: the older-history walk stops until the next activation.
    func deactivate() async {
        await deepHistory?.suspend()
    }

    /// Sign-out or a lost session: no work for anyone.
    func stop() {
        deepHistory?.end()
        solarHealth?.end()
        lastScope = nil
    }

    /// Forget a site's older-history walk and Solar Health on this device.
    func forget(scope: SolarForecastSiteScope) async {
        await deepHistory?.forget(scope: scope)
        await solarHealth?.forget(scope: scope)
    }

    /// After the action a pause asked for (reconnecting Tesla, signing in) succeeds.
    func resumePaused(accountScopeID: String, reason: SiteDeepHistory.PauseReason) async {
        await deepHistory?.resumePaused(accountScopeID: accountScopeID, reason: reason)
    }

    /// The app's lifecycle over the shared stores. Solar Health and the walk's start read the server's
    /// setup through `setup`.
    static func live(
        api: any SiteDaysFillAPI & SiteDayYearFilesAPI, historySync: SolarHistorySync,
        setup: ServerSolarLayoutRecords = .shared
    ) -> SiteHistoryLifecycle {
        let environment = LiveSiteDeepHistoryEnvironment(
            api: api, historySync: historySync, setup: setup,
            yearFiles: SiteDayYearFileLoader(api: api, history: historySync.history))
        let lifecycle = SiteHistoryLifecycle(
            deepHistory: SiteDeepHistoryModel(deepHistory: SiteDeepHistory(environment: environment)),
            solarHealth: SolarHealthModel(history: historySync.history, records: setup)
        )
        Task { await lifecycle.observeLayoutChanges(of: setup) }
        return lifecycle
    }
}
