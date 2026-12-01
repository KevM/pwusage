import Foundation
import PWUsageCore

/// What can watch onboarding progress. Each says so on appear and disappear; progress is watched
/// while any of them is on screen and the app is in the foreground.
enum SolarSetupWatcher: Hashable {
    case solarSystem
    case banner
}

extension PWUsageAppModel {
    /// The selected site's history status, never another site's or account's.
    var siteHistoryStatus: SiteHistoryStatus? {
        guard let status = solarProgress.status, status.scope.siteID == selectedSiteID,
              status.scope.accountScopeID == accountScopeID else { return nil }
        return status
    }

    /// The found system has been seen on the Solar System screen.
    func solarSystemRevealSeen() {
        solarProgress.acknowledgeReveal()
    }

    /// The server reopens onboarding itself after a location change; read what it says now.
    func homeLocationSaved() {
        guard sessionVerified else { return }
        updateSolarProgress()
    }

    /// Solar System or the banner appeared (`true`) or went away (`false`).
    func setWatchingSolarSetup(_ watcher: SolarSetupWatcher, _ isWatching: Bool) {
        if isWatching {
            solarSetupWatchers.insert(watcher)
        } else {
            solarSetupWatchers.remove(watcher)
        }
        updateSolarProgress()
    }

    /// Progress follows the selected site of a verified, foreground session, and is watched only
    /// while something on screen shows it.
    func updateSolarProgress() {
        guard sceneIsActive, sessionVerified, screenState == .signedIn,
              let accountScopeID, let selectedSiteID else {
            solarProgress.setWatching(false)
            return
        }
        solarProgress.activate(scope: SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: selectedSiteID))
        solarProgress.setWatching(!solarSetupWatchers.isEmpty)
    }

    /// Older history and Solar Health follow the selected site of a verified, foreground session,
    /// and so does onboarding progress.
    func updateSiteHistory() {
        updateSolarProgress()
        guard let siteHistory else { return }
        guard sceneIsActive, sessionVerified, screenState == .signedIn,
              let accountScopeID, let selectedSiteID else {
            Task { await siteHistory.deactivate() }
            return
        }
        let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: selectedSiteID)
        siteHistory.activate(scope: scope)
    }

    /// A new server body for the selected site (detection finished, another device saved): the
    /// dashboard looks its layout up again. Once per app model; the live one lives as long as the app,
    /// and the demo's listens to its own offline records.
    func observeSolarSetup(_ records: ServerSolarLayoutRecords) {
        Task { [weak self] in
            guard self != nil else { return }
            await records.addOnChange { [weak self] scope in
                Task { @MainActor [weak self] in self?.coordinator?.solarSetupChanged(scope: scope) }
            }
        }
    }
}
