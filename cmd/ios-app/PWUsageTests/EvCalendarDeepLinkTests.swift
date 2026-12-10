import Foundation
@testable import PWUsage
import Testing

extension PWUsageAppModelTests {
    @Test("Smart Shift deep link switches to target site, tab, and focused EV job")
    func smartShiftDeepLinkOpensTargetSiteAndJob() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("site-1"), Self.site("site-2")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        #expect(model.selectedSiteID == "site-1")

        let url = try #require(URL(string: "pwusage://smart-shift?siteId=site-2&jobId=car-2"))
        await model.openNavigationURL(url)

        #expect(model.selectedSiteID == "site-2")
        #expect(model.selectedTab == .smartShift)
        #expect(model.coordinator?.focusedEvVehicleJobID == "car-2")
    }
}
