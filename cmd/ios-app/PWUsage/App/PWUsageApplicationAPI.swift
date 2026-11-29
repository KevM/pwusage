import PWUsageCore

@MainActor
protocol PWUsageApplicationAPI: MobileDashboardDataAPI, MobileLoadPlanningDataAPI, MobileSolarHistoryDataAPI,
    MobileBillingDayAPI, MobileTrmnlAPI, MobileAuthAPI, SmartShiftJobsTransport {
    func fetchSites() async throws -> [MobileSite]
}
