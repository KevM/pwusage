import Foundation
import Observation
import PWUsageCore

/// Hosts the user-started older-history download for the selected site in the foreground.
@MainActor
@Observable
final class SiteHistoryLifecycle {
    /// The user-started load of older history. It follows the selected site.
    let deepHistory: SiteDeepHistoryModel?
    /// The selected site while the app is in the foreground.
    private(set) var lastScope: SolarForecastSiteScope?

    init(deepHistory: SiteDeepHistoryModel? = nil) {
        self.deepHistory = deepHistory
    }

    /// Follow the selected site and resume any download the user started.
    func activate(scope: SolarForecastSiteScope) {
        if lastScope != scope { lastScope = scope }
        Task { await deepHistory?.activate(scope: scope) }
    }

    /// Leaving the foreground: the older-history walk stops until the next activation.
    func deactivate() async {
        await deepHistory?.suspend()
    }

    /// Sign-out or a lost session: no work for anyone.
    func stop() {
        deepHistory?.end()
        lastScope = nil
    }

    /// Forget a site's older-history walk on this device.
    func forget(scope: SolarForecastSiteScope) async {
        await deepHistory?.forget(scope: scope)
    }

    /// After the action a pause asked for (reconnecting Tesla, signing in) succeeds.
    func resumePaused(accountScopeID: String, reason: SiteDeepHistory.PauseReason) async {
        await deepHistory?.resumePaused(accountScopeID: accountScopeID, reason: reason)
    }

    /// The walk uses shared setup to find where older history begins.
    static func live(
        api: any SiteDaysFillAPI & SiteDayYearFilesAPI, historySync: SolarHistorySync,
        setup: ServerSolarLayoutRecords = .shared
    ) -> SiteHistoryLifecycle {
        let environment = LiveSiteDeepHistoryEnvironment(
            api: api, historySync: historySync, setup: setup,
            yearFiles: SiteDayYearFileLoader(api: api, history: historySync.history))
        return SiteHistoryLifecycle(
            deepHistory: SiteDeepHistoryModel(deepHistory: SiteDeepHistory(environment: environment))
        )
    }
}
