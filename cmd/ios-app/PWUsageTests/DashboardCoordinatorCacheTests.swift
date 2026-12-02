import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension DashboardCoordinatorTests {
    @Test("Disk snapshots preserve timestamps and restore only the selected site")
    func diskSnapshotsRestorePerSite() async throws {
        let fileURL = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            .appendingPathComponent("site-store.json")
        defer { try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent()) }
        let siteStore = SiteStore(fileURL: fileURL)
        siteStore.storeSites([MobileSite(id: "site-1", name: "Home", utility: "Utility"),
                              MobileSite(id: "site-2", name: "Other", utility: "Utility")])
        let api = DashboardAPISpy()
        let savedAt = Date(timeIntervalSince1970: 1_800_000_000)
        let first = DashboardCoordinator(
            siteID: "site-1", api: api, now: { savedAt }, timerInterval: nil, siteStore: siteStore
        )
        await first.refreshAll(trigger: .userGesture)
        #expect(api.billSiteIDs == ["site-1"])
        let serverBill = try #require(first.bill.response)
        let reloadedStore = SiteStore(fileURL: fileURL)
        let restored = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil, siteStore: reloadedStore)
        #expect(restored.today.response == first.today.response)
        #expect(restored.power.response == first.power.response)
        #expect(restored.bill.response == serverBill)
        #expect(restored.today.lastSuccess == savedAt)
        #expect(restored.bill.lastSuccess == savedAt)
        #expect(restored.today.cadence.lastAttempt == nil)
        #expect(restored.today.isRestored)
        #expect(restored.bill.isRestored)

        restored.selectSite("site-2")
        #expect(restored.today.response == nil)
        #expect(restored.power.response == nil)
        #expect(restored.bill.response == nil)
        restored.selectSite("site-1")
        #expect(restored.today.response == first.today.response)
        api.todayError = URLError(.notConnectedToInternet)
        api.billError = URLError(.notConnectedToInternet)
        await restored.refreshAll(trigger: .userGesture)
        #expect(restored.today.response == first.today.response)
        #expect(restored.bill.response == serverBill)
        #expect(restored.today.isUnavailable)
        #expect(restored.today.isRestored)
        api.todayError = nil
        api.billError = nil
        await restored.refreshAll(trigger: .userGesture)
        #expect(!restored.today.isRestored)
        #expect(!restored.bill.isRestored)

        reloadedStore.storeSites([])
        #expect(SiteStore(fileURL: fileURL).snapshot.entries.isEmpty)
    }

    @Test("Legacy bill readings without server provenance are discarded")
    func legacyBillCacheIsDiscarded() async throws {
        let fileURL = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            .appendingPathComponent("site-store.json")
        defer { try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent()) }
        let siteStore = SiteStore(fileURL: fileURL)
        siteStore.storeSites([MobileSite(id: "site-1", name: "Home", utility: "Utility")])
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil, siteStore: siteStore)
        await coordinator.refreshAll(trigger: .userGesture)
        var legacy = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: fileURL)) as? [String: Any])
        legacy.removeValue(forKey: "serverBillSiteIDs")
        try JSONSerialization.data(withJSONObject: legacy).write(to: fileURL)
        let restored = DashboardCoordinator(
            siteID: "site-1", api: api, timerInterval: nil, siteStore: SiteStore(fileURL: fileURL)
        )
        #expect(restored.today.response != nil)
        #expect(restored.bill.response == nil)
    }

    @Test("Discarding a session ignores an in-flight response and cannot refill cache")
    func discardedSessionCannotRefillCache() async {
        let fileURL = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            .appendingPathComponent("site-store.json")
        defer { try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent()) }
        let siteStore = SiteStore(fileURL: fileURL)
        siteStore.storeSites([MobileSite(id: "site-1", name: "Home", utility: "Utility")])
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil, siteStore: siteStore)
        let refresh = Task { await coordinator.refreshAll(trigger: .userGesture) }
        await api.waitUntilTodayRequestStarts()
        coordinator.authenticationInvalidated()
        coordinator.scenePhaseChanged(isActive: false)
        siteStore.clear()
        api.resumeRequests()
        await refresh.value
        #expect(coordinator.today.response == nil)
        #expect(siteStore.snapshot.entries.isEmpty)
        #expect(SiteStore(fileURL: fileURL).snapshot.sites.isEmpty)
        #expect(api.billSiteIDs.isEmpty)
    }
}
