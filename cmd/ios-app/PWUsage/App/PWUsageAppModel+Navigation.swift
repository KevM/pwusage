import Combine
import PWUsageCore
import SwiftUI

extension PWUsageAppModel {
    func refreshDashboard(trigger: DashboardCoordinator.RefreshTrigger = .userGesture) async {
        if sessionVerified {
            await coordinator?.refreshAll(trigger: trigger)
        } else {
            await reloadSitesAfterSignIn()
        }
    }

    func selectSite(_ site: MobileSite) {
        guard selectedSiteID != site.id else { return }
        selectedSiteID = site.id
        userDefaults.set(site.id, forKey: Self.selectedSiteDefaultsKey)
        coordinator?.selectSite(site.id)
        updateSiteHistory()
        warmSmartShift(siteID: site.id, includeCoordinator: false)
    }

    /// Prefetches Smart Shift jobs and planning data after sign-in or a site switch, so opening the
    /// Smart Shift tab doesn't start from scratch.
    func warmSmartShift(siteID: String, includeCoordinator: Bool = true) {
        guard sessionVerified else { return }
        let store = loadProfileStore(siteID: siteID)
        let targetCoordinator = includeCoordinator && selectedTab != .smartShift ? coordinator : nil
        Task {
            async let jobs: Void = store.refreshIfStale()
            if let targetCoordinator, targetCoordinator.selectedSiteID == siteID {
                await targetCoordinator.loadTimingDetailAppeared(surface: nil)
            }
            await jobs
        }
    }

    /// A site's Jobs come from the server through the model's API. Their saved copy lives beside the
    /// model's other settings, so a model on its own defaults (the screenshot run) keeps it there too.
    /// One store per site for the session: leaving a home and coming back finds the same store, so a
    /// write still in flight lands in the list on screen rather than in an abandoned copy.
    func loadProfileStore(siteID: String) -> LoadProfileStore {
        if let store = jobsStores[siteID] { return store }
        let store = LoadProfileStore(
            siteID: siteID, transport: api, cache: SiteJobsCache(userDefaults: userDefaults),
            picks: JobPickStore(userDefaults: userDefaults))
        jobsStores[siteID] = store
        return store
    }

    /// Rebuilds every tab's stack for an external route, Settings' path included.
    func resetNavigation() {
        externalNavigationID = UUID()
        settingsPath = []
    }

    func selectTab(_ tab: AppTab) {
        selectedTab = tab
        userDefaults.set(tab.rawValue, forKey: Self.selectedTabDefaultsKey)
    }

    func openNavigationURL(_ url: URL) async {
        // The demo never navigates to a real site, whatever opened the app.
        // Dropping tab-level sheets ensures the root-level demo sheet can present.
        if isDemo {
            resetNavigation()
            presentDemoSheet()
            return
        }
        if url == DashboardLink.url {
            dismissCompetingPresentations()
            resetNavigation()
            selectTab(.home)
            return
        }
        if let target = SmartShiftLink.target(from: url) {
            await openSmartShift(target)
            return
        }
        guard url.scheme == "pwusage", url.host == "battery-hold" else { return }
        guard let siteID = BatteryHoldLink.siteID(from: url) else {
            pendingBatteryHoldSiteID = nil
            dismissCompetingPresentations()
            batteryHoldNavigationMessage = "Choose a site in the Battery Saver control’s configuration, then try again."
            return
        }
        await openBatteryHold(siteID: siteID)
    }

    func openBatteryHold(siteID: String) async {
        pendingBatteryHoldSiteID = siteID
        batteryHoldNavigationMessage = nil
        dismissCompetingPresentations()
        // Even a warm launch rechecks the current account's sites. A saved picker
        // entry and the dashboard cache are never evidence of current access.
        await reloadSitesAfterSignIn()
    }

    func openSmartShift(_ target: SmartShiftLinkTarget) async {
        pendingSmartShiftRoute = target
        dismissCompetingPresentations()
        if sessionVerified, !sites.isEmpty {
            resolveSmartShiftNavigation()
        } else {
            await reloadSitesAfterSignIn()
        }
    }

    /// Shows the In Demo Mode sheet over whatever is presented.
    func presentDemoSheet() {
        dismissCompetingPresentations()
        isDemoSheetPresented = true
    }

    /// The loading overlay and the launcher alert both live on the root view, so
    /// anything already presented above it would hide them. An external launch
    /// closes those before it starts waiting on the network.
    func dismissCompetingPresentations() {
        isSitePickerPresented = false
        coordinator?.presentedSheet = nil
    }

    /// Dismissing the launcher alert abandons the request. Without this the
    /// pending site survives and hijacks the next successful site load.
    func cancelBatteryHoldNavigation() {
        pendingBatteryHoldSiteID = nil
        batteryHoldNavigationMessage = nil
    }

    func resolveBatteryHoldNavigation() {
        guard let requestedID = pendingBatteryHoldSiteID else { return }
        pendingBatteryHoldSiteID = nil
        guard let site = sites.first(where: { $0.id == requestedID }) else {
            batteryHoldNavigationMessage = "This control’s site is no longer available to this account. "
                + "Choose an available site in the control’s configuration."
            return
        }
        selectSite(site)
        // Rebuild only for an external route: this drops the old navigation path
        // and every dashboard/detail modal before the new host opens the sheet.
        resetNavigation()
        selectedTab = .smartShift
        coordinator?.isBatteryHoldSheetPresented = true
    }

    func resolveSmartShiftNavigation() {
        guard let target = pendingSmartShiftRoute else { return }
        pendingSmartShiftRoute = nil
        if let siteID = target.siteID {
            guard let site = sites.first(where: { $0.id == siteID }) else { return }
            selectSite(site)
        }
        resetNavigation()
        selectTab(.smartShift)
        coordinator?.focusedEvVehicleJobID = target.jobID
    }
}

struct SmartShiftLinkTarget: Equatable, Sendable {
    let siteID: String?
    let jobID: String?
}

enum SmartShiftLink {
    static func target(from url: URL) -> SmartShiftLinkTarget? {
        guard url.scheme == "pwusage", url.host == "smart-shift" else { return nil }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let siteID = items.first(where: { $0.name == "siteId" })?.value?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let jobID = items.first(where: { $0.name == "jobId" })?.value?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return SmartShiftLinkTarget(
            siteID: siteID?.isEmpty == false ? siteID : nil,
            jobID: jobID?.isEmpty == false ? jobID : nil
        )
    }
}
