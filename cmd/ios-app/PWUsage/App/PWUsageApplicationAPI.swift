import PWUsageCore

@MainActor
protocol PWUsageApplicationAPI: MobileDashboardDataAPI, MobileLoadPlanningDataAPI, MobileSolarHistoryDataAPI,
    MobileBillingDayAPI, MobileTrmnlAPI, MobileAuthAPI, SmartShiftJobsTransport,
    SolarSetupAPI {
    func fetchSites() async throws -> [MobileSite]
}
