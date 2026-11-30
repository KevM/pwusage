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
        return Self.visibleHistoryStatus(status, awaitingCloudRecords: awaitsSolarCloudRecords)
    }

    /// Nothing to show yet for a site without a location while iCloud may still bring one, so
    /// the banner never asks for a location the user already gave.
    static func visibleHistoryStatus(
        _ status: SiteHistoryStatus, awaitingCloudRecords: Bool
    ) -> SiteHistoryStatus? {
        awaitingCloudRecords && status.location == .none ? nil : status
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
    func updateHistoryOnboarding() {
        updateSolarProgress()
        guard let historyOnboarding else { return }
        guard sceneIsActive, sessionVerified, screenState == .signedIn,
              let accountScopeID, let selectedSiteID else {
            Task { await historyOnboarding.deactivate() }
            return
        }
        let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: selectedSiteID)
        historyOnboarding.activate(scope: scope)
    }

    func wireCloudSyncListener(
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

    /// A new server body for the selected site (detection finished, another device saved): the
    /// dashboard looks its layout up again. Once per app model, which lives as long as the app.
    func observeSolarSetup(_ records: ServerSolarLayoutRecords) {
        Task { [weak self] in
            guard self != nil else { return }
            await records.addOnChange { [weak self] scope in
                Task { @MainActor [weak self] in self?.coordinator?.solarSetupChanged(scope: scope) }
            }
        }
    }

    /// A callback queued before sign-out must not start account work afterwards.
    func solarLayoutRecordChanged(_ scope: SolarForecastSiteScope, from session: SolarCloudSession) async {
        guard session.isValid, session === solarCloudSession else { return }
        let activeScope = coordinator?.solarScope
            ?? BackgroundSolarLayoutDetection.defaultScope(userDefaults: userDefaults)
        guard scope == activeScope else { return }
        updateHistoryOnboarding()
        solarRunner?.onRecordChanged?(scope)
    }
}
