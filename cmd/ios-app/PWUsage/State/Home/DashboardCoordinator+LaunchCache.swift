import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Attach the app-owned snapshot even when a custom coordinator factory is used.
    /// Saved presentation does not authorize account requests; the app must verify
    /// site access before enabling polling, detail refreshes, or forecast setup.
    func restoreLaunchCache(_ siteStore: SiteStore?, sessionVerified: Bool = true) {
        self.sessionVerified = sessionVerified
        self.siteStore = siteStore
        if sessionVerified { siteStore?.selectWidgetSite(selectedSiteID) }
        restoreCachedReadings()
    }

    func restoreCachedReadings() {
        restoreSolarAnalysis()
        restoreEvPlan()
        if let meta = siteStore?.metadata(siteID: selectedSiteID) {
            billingDay = meta.billingDay
        }
        if let storedToday = siteStore?.today(siteID: selectedSiteID) {
            let zone = TimeZone(identifier: storedToday.timeZoneIdentifier) ?? .gmt
            today.response = SiteTodayState(
                timeZone: zone,
                localDate: storedToday.localDate,
                status: storedToday.status,
                day: storedToday.day,
                etag: storedToday.etag,
                checkedAt: storedToday.checkedAt
            )
            today.lastSuccess = storedToday.savedAt
            today.isRestored = true
            if let day = storedToday.day, let flowDay = EnergyFlowDay(record: day) {
                todayFlowDay = flowDay
            }
        }
        if let storedPower = siteStore?.power(siteID: selectedSiteID),
           storedPower.response.siteID == selectedSiteID {
            power.response = storedPower.response
            power.lastSuccess = storedPower.savedAt
            power.isRestored = true
        }
        if let storedBill = siteStore?.bill(siteID: selectedSiteID),
           storedBill.response.site.id == selectedSiteID {
            bill.response = storedBill.response
            bill.lastSuccess = storedBill.savedAt
            bill.isRestored = true
        }
        if let storedTariffs = siteStore?.tariffs(siteID: selectedSiteID),
           storedTariffs.timeline.siteId == selectedSiteID {
            tariffs.response = storedTariffs.timeline
            tariffs.lastSuccess = storedTariffs.savedAt
            tariffs.isRestored = true
            savingsTimeline = storedTariffs.timeline
        }
        // Attempts stay nil: every launch/site switch still refreshes immediately.
        holdStaleReadings(at: now())
        if todayFlowDay == nil {
            // Fall back to the history store when no today day record was cached in SiteStore.
            Task { await refreshTodayFlowDay() }
        }
    }
}
