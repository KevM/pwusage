import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    nonisolated private static let flowNow = Date(timeIntervalSince1970: 1792497600)
    nonisolated private static let flowDayStart = Date(timeIntervalSince1970: 1792454400)

    /// A UTC day with readings in the first `slots` five-minute slots.
    private static func flowDay(slots: Int) -> EnergyFlowDay {
        let series = (0 ..< 288).map { $0 < slots ? Float(1) : nil }
        return EnergyFlowDay(day: "2026-10-20", dayStart: flowDayStart, solarWh: series, loadWh: series,
                             gridWh: series, batteryWh: series, batterySoc: series)
    }

    nonisolated private static func liveBody(through: Date) -> Data {
        let stamp = ISO8601DateFormatter().string(from: through)
        return Data("""
        {"version":1,"site":{"id":"preview","name":"Home","timezone":"UTC","localDate":"2026-10-20"},
        "live":{"solarPower":0,"loadPower":0,"batteryPower":0,"gridPower":0},
        "today":{"homeKwh":42,"solarKwh":18,"gridNetKwh":-4,"batteryNetKwh":-2},"todayComplete":true,
        "stateOfCharge":78,"sources":{"energyDataThrough":"\(stamp)","stateOfChargeAt":"\(stamp)"}}
        """.utf8)
    }

    nonisolated private static func daysBody(slots: Int?) -> Data {
        let formatter = ISO8601DateFormatter()
        let start = formatter.string(from: flowDayStart)
        guard let slots else {
            return Data("""
            {"version":1,"timeZone":"UTC","days":[{"day":"2026-10-20","dayStart":"\(start)","status":"missing"}]}
            """.utf8)
        }
        let series = (0 ..< 288).map { $0 < slots ? "1" : "null" }.joined(separator: ",")
        return Data("""
        {"version":1,"timeZone":"UTC","days":[{"day":"2026-10-20","dayStart":"\(start)","status":"open",
        "fetchedAt":"\(formatter.string(from: flowNow))","solarWh":[\(series)],"loadWh":[\(series)],
        "gridWh":[\(series)],"batteryWh":[\(series)],"batterySoc":[\(series)]}]}
        """.utf8)
    }

    /// A store holding an app selection whose flow day has `slots` readings, ending `slots * 5` minutes into the day.
    private static func selectionStore(
        slots: Int, directory: URL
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

    private func flowRefresher(_ store: TodayEnergySnapshotStore) -> TodayEnergyWidgetRefresh {
        TodayEnergyWidgetRefresh(origin: URL(string: "https://pwusage.test")!, session: session, store: store)
    }

    @Test("Widget carries the app's flow day across a live refresh without fetching days")
    func widgetCarriesAppFlowDayAcrossLiveRefresh() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, selection) = try Self.selectionStore(slots: 132, directory: directory)
        var paths: [String] = []
        StubURLProtocol.requestHandler = { request in
            paths.append(request.url?.path ?? "")
            let through = try #require(selection.flowDay?.lastReadingEnd)
            return (try Self.response(request, status: 200), Self.liveBody(through: through))
        }
        let updated = await flowRefresher(store).load(at: Self.flowNow)
        #expect(paths == ["/api/site/preview/live"])
        #expect(updated?.energy.homeKwh == 42)
        #expect(updated?.flowDay == selection.flowDay)
        #expect(updated?.solarForecast == selection.solarForecast)
    }

    @Test("Widget tops up a flow day that ends before the live reading")
    func widgetTopsUpBehindFlowDay() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, selection) = try Self.selectionStore(slots: 120, directory: directory)
        var requests: [URL] = []
        StubURLProtocol.requestHandler = { request in
            let url = try #require(request.url)
            requests.append(url)
            let body = url.path.hasSuffix("/days") ? Self.daysBody(slots: 144) : Self.liveBody(through: Self.flowNow)
            return (try Self.response(request, status: 200), body)
        }
        let refresher = flowRefresher(store)
        let updated = await refresher.load(at: Self.flowNow)
        #expect(requests.map(\.path) == ["/api/site/preview/live", "/api/site/preview/days"])
        let daysURL = try #require(requests.dropFirst().first)
        let components = try #require(URLComponents(url: daysURL, resolvingAgainstBaseURL: false))
        #expect(components.queryItems == [URLQueryItem(name: "from", value: "2026-10-20")])
        #expect(updated?.flowDay?.lastReadingEnd == Self.flowNow)
        #expect(store.load() == selection)

        StubURLProtocol.requestHandler = { _ in throw URLError(.notConnectedToInternet) }
        let cached = await refresher.load(at: Self.flowNow.addingTimeInterval(600))
        #expect(cached?.flowDay?.lastReadingEnd == Self.flowNow)
    }

    @Test("A failed or empty days fetch keeps the carried flow day and the new totals")
    func topUpFailureKeepsCarriedDay() async throws {
        let failures = ["offline", "server error", "missing"]
        for failure in failures {
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: directory) }
            let (store, selection) = try Self.selectionStore(slots: 120, directory: directory)
            StubURLProtocol.requestHandler = { request in
                if request.url?.path.hasSuffix("/days") == true {
                    switch failure {
                    case "offline": throw URLError(.notConnectedToInternet)
                    case "server error": return (try Self.response(request, status: 500), Data())
                    default: return (try Self.response(request, status: 200), Self.daysBody(slots: nil))
                    }
                }
                return (try Self.response(request, status: 200), Self.liveBody(through: Self.flowNow))
            }
            let updated = await flowRefresher(store).load(at: Self.flowNow)
            #expect(updated?.energy.homeKwh == 42)
            #expect(updated?.flowDay == selection.flowDay)
        }
    }

    @Test("Widget discards a topped-up result when the selection changed during the days fetch")
    func topUpDiscardsResultAfterSelectionChanges() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, _) = try Self.selectionStore(slots: 120, directory: directory)
        StubURLProtocol.requestHandler = { request in
            if request.url?.path.hasSuffix("/days") == true {
                store.clear()
                return (try Self.response(request, status: 200), Self.daysBody(slots: 144))
            }
            return (try Self.response(request, status: 200), Self.liveBody(through: Self.flowNow))
        }
        #expect(await flowRefresher(store).load(at: Self.flowNow) == nil)
        #expect(!FileManager.default.fileExists(atPath: store.refreshFileURL.path))
    }

    @Test("A lagging days endpoint is asked at most once every fifteen minutes")
    func widgetBacksOffLaggingDaysFetches() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, _) = try Self.selectionStore(slots: 120, directory: directory)
        var daysRequests = 0
        StubURLProtocol.requestHandler = { request in
            if request.url?.path.hasSuffix("/days") == true {
                daysRequests += 1
                return (try Self.response(request, status: 200), Self.daysBody(slots: 120))
            }
            return (try Self.response(request, status: 200), Self.liveBody(through: Self.flowNow))
        }
        let refresher = flowRefresher(store)
        _ = await refresher.load(at: Self.flowNow)
        #expect(daysRequests == 1)
        _ = await refresher.load(at: Self.flowNow.addingTimeInterval(600))
        #expect(daysRequests == 1, "Ten minutes later the lagging day must not be asked again.")
        _ = await refresher.load(at: Self.flowNow.addingTimeInterval(16 * 60))
        #expect(daysRequests == 2)
    }

    @Test("A same-site app rewrite keeps the widget's newer topped-up day during the days backoff")
    func appRewriteKeepsNewerToppedUpDay() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (store, selection) = try Self.selectionStore(slots: 120, directory: directory)
        var daysRequests = 0
        StubURLProtocol.requestHandler = { request in
            if request.url?.path.hasSuffix("/days") == true {
                daysRequests += 1
                return (try Self.response(request, status: 200), Self.daysBody(slots: 144))
            }
            return (try Self.response(request, status: 200), Self.liveBody(through: Self.flowNow))
        }
        let refresher = flowRefresher(store)
        _ = await refresher.load(at: Self.flowNow)
        #expect(daysRequests == 1)

        // The app republishes the same site and day from its older local history.
        var rewritten = selection
        rewritten.energy.homeKwh += 1
        try store.save(rewritten)
        StubURLProtocol.requestHandler = { request in
            if request.url?.path.hasSuffix("/days") == true { daysRequests += 1 }
            return (try Self.response(request, status: 200),
                    Self.liveBody(through: Self.flowNow.addingTimeInterval(600)))
        }
        let updated = await refresher.load(at: Self.flowNow.addingTimeInterval(600))
        #expect(daysRequests == 1, "Still inside the backoff.")
        #expect(updated?.flowDay?.lastReadingEnd == Self.flowNow)
    }
}
