import Foundation
import os
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    nonisolated private static let flowNow = Date(timeIntervalSince1970: 1_792_497_600)
    nonisolated private static let flowDayStart = Date(timeIntervalSince1970: 1_792_454_400)

    /// A UTC day with readings in the first `slots` five-minute slots.
    private static func flowDay(slots: Int) -> EnergyFlowDay {
        let series = (0 ..< 288).map { $0 < slots ? Float(1) : nil }
        return EnergyFlowDay(
            day: "2026-10-20",
            dayStart: flowDayStart,
            solarWh: series,
            loadWh: series,
            gridWh: series,
            batteryWh: series,
            batterySoc: series
        )
    }

    nonisolated private static func powerBody(through: Date, soc: Double = 78) -> Data {
        let stamp = ISO8601DateFormatter().string(from: through)
        return Data("""
        {"version":1,"siteID":"preview",
         "live":{"solarPower":0,"loadPower":0,"batteryPower":0,"gridPower":0},
         "stateOfCharge":\(soc),"sources":{"liveStatusAt":"\(stamp)","stateOfChargeAt":"\(stamp)"}}
        """.utf8)
    }

    /// A store holding an app selection whose flow day has `slots` readings, ending `slots * 5` minutes into the day.
    private static func selectionStore(
        slots: Int,
        directory: URL
    ) throws -> (TodayEnergySnapshotStore, TodayEnergySnapshot) {
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        var selection = TodayEnergySnapshot.sample(at: flowNow.addingTimeInterval(-3600))
        let day = flowDay(slots: slots)
        selection.energy.energyDataThrough = day.lastReadingEnd
        selection.flowDay = day
        selection.solarForecast = [SolarForecastInterval(periodStart: flowDayStart, periodEnd: flowNow, powerKw: 3)]
        try store.save(selection)
        return (store, selection)
    }

    private func flowRefresher(
        _ store: TodayEnergySnapshotStore,
        siteStoreFile: SiteStoreFile? = nil
    ) -> TodayEnergyWidgetRefresh {
        TodayEnergyWidgetRefresh(
            origin: URL(string: "https://pwusage.test")!,
            session: session,
            store: store,
            siteStoreFile: siteStoreFile
        )
    }

    @Test("Widget derives flowDay and sparklines from /days/today/refresh while preserving solarForecast")
    func widgetDerivesFlowDayFromTodayRefresh() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, selection) = try Self.selectionStore(slots: 120, directory: directory)
        let updatedDay = Self.widgetDayRecord(day: "2026-10-20", dayStart: Self.flowDayStart, slots: 144)

        let recordedPaths = OSAllocatedUnfairLock(initialState: [String]())
        StubURLProtocol.requestHandler = { request in
            let path = request.url?.path ?? ""
            recordedPaths.withLock { $0.append(path) }
            if path == "/api/site/preview/days/today/refresh" {
                let body = SiteTodayRefreshResponseFixture.json(
                    timeZone: "UTC",
                    status: "changed",
                    unchanged: false,
                    day: updatedDay,
                    etag: "etag-144"
                )
                return (try Self.response(request, status: 200), body)
            }
            return (try Self.response(request, status: 200), Self.powerBody(through: Self.flowNow))
        }

        let updated = await flowRefresher(store).load(at: Self.flowNow)
        let paths = recordedPaths.withLock { Set($0) }
        #expect(paths == ["/api/site/preview/days/today/refresh", "/api/site/preview/power"])
        #expect(updated?.flowDay == EnergyFlowDay(record: updatedDay))
        #expect(updated?.sparklines != .empty)
        #expect(updated?.solarForecast == selection.solarForecast)
        #expect(store.load() == selection)
    }

    @Test("Widget reuses its cached SiteDayRecord on unchanged:true across refreshes")
    func widgetReusesCachedDayOnUnchanged() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, selection) = try Self.selectionStore(slots: 120, directory: directory)
        let dayRecord = Self.widgetDayRecord(
            day: "2026-10-20",
            dayStart: Self.flowDayStart,
            slots: 144,
            homeWhPerSlot: 200
        )

        let refreshETags = OSAllocatedUnfairLock(initialState: [String?]())
        let sendUnchanged = OSAllocatedUnfairLock(initialState: false)
        let currentSoc = OSAllocatedUnfairLock(initialState: 72.0)
        let powerTime = OSAllocatedUnfairLock(initialState: Self.flowNow)

        StubURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/site/preview/days/today/refresh" {
                let data = try Self.bodyData(from: request)
                let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
                let knownEtag = body["knownEtag"] as? String
                refreshETags.withLock { $0.append(knownEtag) }
                let unchanged = sendUnchanged.withLock { $0 }
                let payload = SiteTodayRefreshResponseFixture.json(
                    timeZone: "UTC",
                    status: unchanged ? "current" : "changed",
                    unchanged: unchanged,
                    day: unchanged ? nil : dayRecord,
                    etag: "etag-144"
                )
                return (try Self.response(request, status: 200), payload)
            }
            let soc = currentSoc.withLock { $0 }
            let stamp = powerTime.withLock { $0 }
            return (try Self.response(request, status: 200), Self.powerBody(through: stamp, soc: soc))
        }

        let refresher = flowRefresher(store)
        let first = await refresher.load(at: Self.flowNow)
        #expect(first?.energy.homeKwh == 28.8)
        #expect(first?.stateOfCharge(at: Self.flowNow) == 72)

        sendUnchanged.withLock { $0 = true }
        currentSoc.withLock { $0 = 85 }
        let secondTime = Self.flowNow.addingTimeInterval(600)
        powerTime.withLock { $0 = secondTime }
        let second = await refresher.load(at: secondTime)
        #expect(second?.energy.homeKwh == 28.8)
        #expect(second?.flowDay == EnergyFlowDay(record: dayRecord))
        #expect(second?.stateOfCharge(at: secondTime) == 85)
        #expect(refreshETags.withLock { $0 } == [nil, "etag-144"])
        #expect(store.load() == selection)
    }

    @Test("Widget discards result when selection is cleared mid-refresh")
    func discardsResultAfterSelectionClears() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, _) = try Self.selectionStore(slots: 120, directory: directory)
        let dayRecord = Self.widgetDayRecord(day: "2026-10-20", dayStart: Self.flowDayStart, slots: 144)

        StubURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/site/preview/days/today/refresh" {
                store.clear()
                let body = SiteTodayRefreshResponseFixture.json(
                    timeZone: "UTC",
                    status: "current",
                    unchanged: false,
                    day: dayRecord,
                    etag: "etag-cleared"
                )
                return (try Self.response(request, status: 200), body)
            }
            return (try Self.response(request, status: 200), Self.powerBody(through: Self.flowNow))
        }
        #expect(await flowRefresher(store).load(at: Self.flowNow) == nil)
        #expect(!FileManager.default.fileExists(atPath: store.refreshFileURL.path))
    }

    @Test("Same-site app rewrite keeps widget's newer cached day when SiteStore is older")
    func appRewriteKeepsNewerWidgetDay() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, selection) = try Self.selectionStore(slots: 120, directory: directory)
        let siteStoreFile = try Self.seedSiteStoreFile(in: directory, slots: 120, etag: "etag-120")

        let newerDay = Self.widgetDayRecord(day: "2026-10-20", dayStart: Self.flowDayStart, slots: 144)
        let observedETags = OSAllocatedUnfairLock(initialState: [String?]())
        let useUnchanged = OSAllocatedUnfairLock(initialState: false)
        StubURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/site/preview/days/today/refresh" {
                let data = try Self.bodyData(from: request)
                let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
                let knownEtag = body["knownEtag"] as? String
                observedETags.withLock { $0.append(knownEtag) }
                let unchanged = useUnchanged.withLock { $0 }
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "UTC", status: "current", unchanged: unchanged,
                    day: unchanged ? nil : newerDay, etag: "etag-144"
                ))
            }
            return (
                try Self.response(request, status: 200),
                Self.powerBody(through: Self.flowNow.addingTimeInterval(600))
            )
        }

        let refresher = flowRefresher(store, siteStoreFile: siteStoreFile)
        let first = await refresher.load(at: Self.flowNow)
        #expect(first?.flowDay?.lastReadingEnd == Self.flowNow)

        // The app republishes the selection without advancing SiteStore.
        var rewritten = selection
        rewritten.energy.homeKwh += 1
        try store.save(rewritten)
        useUnchanged.withLock { $0 = true }

        let second = await refresher.load(at: Self.flowNow.addingTimeInterval(600))
        #expect(observedETags.withLock { $0 } == ["etag-120", "etag-144"])
        #expect(second?.flowDay?.lastReadingEnd == Self.flowNow)
    }

    private static func seedSiteStoreFile(
        in directory: URL,
        slots: Int,
        etag: String
    ) throws -> SiteStoreFile {
        let siteStoreFile = SiteStoreFile(fileURL: directory.appendingPathComponent("site-store.json"))
        let olderDay = widgetDayRecord(day: "2026-10-20", dayStart: flowDayStart, slots: slots)
        try siteStoreFile.save(SiteStoreSnapshot(
            sites: [MobileSite(id: "preview", name: "Home", utility: "Utility")],
            selectedSiteID: "preview",
            entries: [
                "preview": SiteStoreSnapshot.Entry(
                    metadata: SiteStoreSnapshot.Metadata(id: "preview", name: "Home", timezone: "UTC"),
                    today: SiteStoreSnapshot.TodayRecord(
                        timeZoneIdentifier: "UTC",
                        localDate: "2026-10-20",
                        status: .current,
                        day: olderDay,
                        etag: etag,
                        savedAt: flowNow.addingTimeInterval(-3600)
                    )
                )
            ]
        ))
        return siteStoreFile
    }
}
