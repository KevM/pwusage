import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Attach the app-owned snapshot even when a custom coordinator factory is used.
    /// Saved presentation does not authorize account requests; the app must verify
    /// site access before enabling polling, detail refreshes, or forecast setup.
    func restoreLaunchCache(_ cache: DashboardCache?, sessionVerified: Bool = true) {
        self.sessionVerified = sessionVerified
        self.cache = cache
        if sessionVerified { cache?.selectWidgetSite(selectedSiteID) }
        restoreCachedReadings()
    }

    func restoreCachedReadings() {
        if let reading = cache?.snapshot.live[selectedSiteID], reading.response.site.id == selectedSiteID {
            live.response = reading.response
            live.lastSuccess = reading.savedAt
            live.isRestored = true
        }
        if let reading = cache?.snapshot.bill[selectedSiteID], reading.response.site.id == selectedSiteID {
            bill.response = reading.response
            bill.lastSuccess = reading.savedAt
            bill.isRestored = true
        }
        // Attempts stay nil: every launch/site switch still refreshes immediately.
        holdStaleReadings(at: now())
        // Today's chart reads the phone's own store, so it can show before any request succeeds.
        Task { await refreshTodayFlowDay() }
    }
}
