import PWUsageCore

@MainActor
protocol PWUsageApplicationAPI: MobileDashboardDataAPI, MobileLoadPlanningDataAPI, SiteDaysAPI,
    MobileBillingDayAPI, MobileTrmnlAPI, MobileAuthAPI, SmartShiftJobsTransport,
    SolarSetupAPI {
    func fetchSites() async throws -> [MobileSite]
}
