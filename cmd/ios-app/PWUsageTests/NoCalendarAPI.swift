@testable import PWUsage
import PWUsageCore

/// A home whose API has no calendars, as the isolated previews' don't.
@MainActor
final class NoCalendarAPI: MobileDashboardDataAPI {
    private let demo = DemoAPI()

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        try await demo.fetchLivePower(siteID: siteID)
    }

    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse {
        try await demo.refreshToday(siteID: siteID, request: request)
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        try await demo.fetchBill(siteID: siteID)
    }
}
