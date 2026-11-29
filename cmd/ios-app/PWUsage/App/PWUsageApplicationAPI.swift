import PWUsageCore

@MainActor
protocol PWUsageApplicationAPI: MobileDashboardDataAPI, MobileLoadPlanningDataAPI, MobileSolarHistoryDataAPI,
    MobileBillingDayAPI, MobileTrmnlAPI, MobileAuthAPI,
    SolarSetupAPI {
    func fetchSites() async throws -> [MobileSite]
}
