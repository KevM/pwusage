import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// A screen that asks for the bill while Today may still import history waits for it, so the bill
/// is priced once from the imported history instead of once before it and again after.
extension DashboardCoordinatorTests {
    @Test("A bill screen opened while the raise refresh waits on live power bills once")
    func billScreenDuringRaiseLivePowerBillsOnce() async throws {
        let api = DashboardAPISpy()
        api.holdPower = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await api.waitUntilPowerRequestStarts()

        let screen = Task { await coordinator.billOutlookAppeared() }
        try await staysTrue { api.billSiteIDs.isEmpty && api.todaySiteIDs.isEmpty }

        api.resumeRequests()
        await screen.value
        try await eventually { coordinator.refreshSettled }

        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.count == 1, "Priced once, after Today.")
        #expect(coordinator.bill.response != nil)
    }

    @Test("A bill screen opened while the raise refresh's Today is in flight bills once")
    func billScreenDuringRaiseTodayBillsOnce() async throws {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await api.waitUntilTodayRequestStarts()

        let screen = Task { await coordinator.billOutlookAppeared() }
        try await staysTrue { api.billSiteIDs.isEmpty }

        api.resumeRequests()
        await screen.value
        try await eventually { coordinator.refreshSettled }

        #expect(api.billSiteIDs.count == 1, "Priced once, after Today.")
    }

    @Test("The sign-in Smart Shift warm-up during the raise refresh bills once")
    func smartShiftWarmUpDuringRaiseBillsOnce() async throws {
        let api = DashboardAPISpy()
        api.holdPower = true
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, planningAPI: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await api.waitUntilPowerRequestStarts()

        let warmUp = Task { await coordinator.loadTimingDetailAppeared(surface: nil) }
        try await eventually { !api.contextSiteIDs.isEmpty }
        try await staysTrue { api.billSiteIDs.isEmpty }

        api.resumeRequests()
        await warmUp.value
        try await eventually { coordinator.refreshSettled }

        #expect(api.billSiteIDs.count == 1, "Priced once, after Today.")
    }

    @Test("A site switch prices the new site's bill once")
    func siteSwitchBillsOnce() async throws {
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, planningAPI: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        try await eventually { coordinator.refreshSettled }

        api.holdPower = true
        coordinator.selectSite("site-2")
        try await eventually { api.powerSiteIDs.last == "site-2" && api.contextSiteIDs.contains("site-2") }
        try await staysTrue { !api.billSiteIDs.contains("site-2") }

        api.resumeRequests()
        try await eventually { coordinator.refreshSettled && coordinator.bill.response?.site.id == "site-2" }
        try await staysTrue { api.billSiteIDs.filter { $0 == "site-2" }.count == 1 }

        #expect(api.billSiteIDs.filter { $0 == "site-2" }.count == 1, "Priced once, after Today.")
    }
}
