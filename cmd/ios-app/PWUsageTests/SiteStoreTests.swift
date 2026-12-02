import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("SiteStore Tests")
struct SiteStoreTests {
    @Test("Stores and restores site primitives, pruning removed sites")
    func storesAndPrunesPrimitives() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("site-store.json")
        let baseTime = Date(timeIntervalSince1970: 1_790_121_600)

        let store = SiteStore(fileURL: fileURL, now: { baseTime }, reloadTimelines: { _ in })
        store.storeSites([
            MobileSite(id: "site-1", name: "Home", utility: "Utility", billingDay: 15),
            MobileSite(id: "site-2", name: "Cabin", utility: "Utility", billingDay: 1)
        ])
        let day = Self.makeDay(at: baseTime)
        store.storeToday(
            SiteStoreSnapshot.TodayRecord(
                timeZoneIdentifier: "UTC",
                localDate: "2026-09-23",
                status: .current,
                day: day,
                etag: "etag-1",
                savedAt: baseTime,
                checkedAt: baseTime
            ),
            for: "site-1"
        )
        store.storeToday(
            SiteStoreSnapshot.TodayRecord(
                timeZoneIdentifier: "UTC",
                localDate: "2026-09-23",
                status: .current,
                day: day,
                etag: "etag-2",
                savedAt: baseTime,
                checkedAt: baseTime
            ),
            for: "site-2"
        )
        let reloaded = SiteStore(fileURL: fileURL)
        #expect(reloaded.metadata(siteID: "site-1")?.billingDay == 15)
        #expect(reloaded.today(siteID: "site-1")?.etag == "etag-1")
        #expect(reloaded.today(siteID: "site-2")?.etag == "etag-2")

        reloaded.storeSites([MobileSite(id: "site-1", name: "Home", utility: "Utility", billingDay: 15)])
        let afterPrune = SiteStore(fileURL: fileURL)
        #expect(afterPrune.today(siteID: "site-1")?.etag == "etag-1")
        #expect(afterPrune.today(siteID: "site-2") == nil)
        #expect(afterPrune.metadata(siteID: "site-2") == nil)
    }

    @Test("Publishes TodayEnergySnapshot from store primitives and clears on sign-out")
    func publishesWidgetSnapshotAndClears() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let storeURL = dir.appendingPathComponent("site-store.json")
        let widgetURL = dir.appendingPathComponent("widget-snapshot.json")
        let baseTime = Date(timeIntervalSince1970: 1_790_121_600)
        var current = baseTime
        var reloadedKinds: [String] = []
        let widgetStore = TodayEnergySnapshotStore(fileURL: widgetURL)
        let store = SiteStore(
            fileURL: storeURL,
            widgetStore: widgetStore,
            now: { current },
            reloadTimelines: { reloadedKinds.append($0) }
        )

        store.storeSites([MobileSite(id: "site-1", name: "Home", utility: "Utility")])
        store.selectWidgetSite("site-1")
        store.storeToday(
            SiteStoreSnapshot.TodayRecord(
                timeZoneIdentifier: "UTC",
                localDate: "2026-09-23",
                status: .current,
                day: Self.makeDay(at: baseTime),
                etag: "etag-1",
                savedAt: baseTime,
                checkedAt: baseTime
            ),
            for: "site-1"
        )
        let widgetSnapshot = try #require(widgetStore.load())
        #expect(widgetSnapshot.siteName == "Home")
        #expect(widgetSnapshot.energy.solarKwh == 2)
        #expect(reloadedKinds == [TodayEnergySnapshot.widgetKind, TodayEnergySnapshot.metricWidgetKind])

        // Rapid power update inside 15 minutes updates file but throttles timeline reloads.
        reloadedKinds.removeAll()
        current = baseTime.addingTimeInterval(60)
        let power = MobileLivePowerResponse(
            version: 1,
            siteID: "site-1",
            live: .init(solarPower: 3_500, loadPower: 900, batteryPower: -2_600, gridPower: 0),
            stateOfCharge: 80,
            sources: .init(liveStatusAt: current, stateOfChargeAt: current)
        )
        store.storePower(power, at: current)
        #expect(widgetStore.load()?.batteryStateOfCharge == 80)
        #expect(reloadedKinds.isEmpty)

        store.clear()
        #expect(store.snapshot.entries.isEmpty)
        #expect(widgetStore.load() == nil)
        #expect(reloadedKinds == [TodayEnergySnapshot.widgetKind, TodayEnergySnapshot.metricWidgetKind])
    }

    private static func makeDay(at dayStart: Date) -> SiteDayRecord {
        var solarWh = [Double?](repeating: nil, count: 288)
        var loadWh = [Double?](repeating: nil, count: 288)
        solarWh[144] = 2_000
        loadWh[144] = 1_000
        return SiteDayRecord(
            day: "2026-09-23",
            dayStart: dayStart,
            status: .open,
            final: false,
            fetchedAt: dayStart.addingTimeInterval(145 * 300),
            totals: DayEnergyTotals(
                solarWh: 2_000,
                loadWh: 1_000,
                importWh: 0,
                exportWh: 1_000,
                chargeWh: 0,
                dischargeWh: 0
            ),
            solarWh: solarWh,
            loadWh: loadWh
        )
    }
}
