import Foundation
@testable import PWUsage
import PWUsageCore

struct SeededWidgetStores {
    let widgetStore: TodayEnergySnapshotStore
    let siteStoreFile: SiteStoreFile
    let dayStart: Date
}

struct RecordedWidgetRequest: Sendable {
    let method: String?
    let path: String?
    let query: String?
    let version: String?
    let knownEtag: String?
}

extension TodayEnergyWidgetRefreshTests {
    nonisolated static func record(_ request: URLRequest) -> RecordedWidgetRequest {
        let components = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
        var knownEtag: String?
        if request.httpMethod == "POST", let body = try? bodyData(from: request) {
            let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
            knownEtag = json?["knownEtag"] as? String
        }
        return RecordedWidgetRequest(
            method: request.httpMethod,
            path: components?.path,
            query: components?.query,
            version: request.value(forHTTPHeaderField: SharedWebSession.appVersionHeaderField),
            knownEtag: knownEtag
        )
    }

    nonisolated static func powerJSON(siteID: String, soc: Double, at date: Date) -> Data {
        let stamp = ISO8601DateFormatter().string(from: date)
        return Data("""
        {"version":1,"siteID":"\(siteID)",
         "live":{"solarPower":2000,"loadPower":800,"batteryPower":-1200,"gridPower":0},
         "stateOfCharge":\(soc),"sources":{"liveStatusAt":"\(stamp)","stateOfChargeAt":"\(stamp)"}}
        """.utf8)
    }

    static func otherSiteSnapshot(at date: Date) -> TodayEnergySnapshot {
        TodayEnergySnapshot(
            siteID: "site-2",
            siteName: "Cabin",
            timezone: "America/Chicago",
            fetchedAt: date,
            energy: TodayEnergy(
                localDate: "2026-10-14",
                homeKwh: 5,
                solarKwh: 8,
                gridNetKwh: -3,
                batteryNetKwh: 0,
                energyDataThrough: date
            )
        )
    }

    static func makeStores(in directory: URL, includeTariffs: Bool) throws -> SeededWidgetStores {
        let chicago = TimeZone(identifier: "America/Chicago") ?? .gmt
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = chicago
        let dayStart = calendar.date(from: DateComponents(year: 2026, month: 10, day: 14)) ?? Date()
        let seedTime = dayStart.addingTimeInterval(10 * 3600)

        let widgetStore = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let siteStoreURL = directory.appendingPathComponent("site-store.json")
        let siteStore = SiteStore(
            fileURL: siteStoreURL,
            widgetStore: widgetStore,
            now: { seedTime },
            reloadTimelines: { _ in }
        )
        siteStore.storeSites([MobileSite(id: "site-1", name: "Home", utility: "Utility")])
        if includeTariffs {
            siteStore.storeTariffs(makeTimeline(), etag: "t-1", for: "site-1", at: seedTime)
        }
        siteStore.storeToday(
            SiteStoreSnapshot.TodayRecord(
                timeZoneIdentifier: "America/Chicago",
                localDate: "2026-10-14",
                status: .current,
                day: makeDay(dayStart: dayStart, slots: 120, loadWhPerSlot: 100, soc: 50),
                etag: "etag-site-1",
                savedAt: seedTime,
                checkedAt: seedTime
            ),
            for: "site-1"
        )
        siteStore.selectWidgetSite("site-1")
        return SeededWidgetStores(
            widgetStore: widgetStore,
            siteStoreFile: SiteStoreFile(fileURL: siteStoreURL),
            dayStart: dayStart
        )
    }

    static func makeDay(
        dayStart: Date,
        day: String = "2026-10-14",
        slots: Int,
        loadWhPerSlot: Double,
        soc: Double
    ) -> SiteDayRecord {
        let solar = (0 ..< 288).map { $0 < slots ? 200.0 : nil }
        let load = (0 ..< 288).map { $0 < slots ? loadWhPerSlot : nil }
        let grid = (0 ..< 288).map { $0 < slots ? -50.0 : nil }
        let battery = (0 ..< 288).map { $0 < slots ? 50.0 : nil }
        let batterySoc = (0 ..< 288).map { $0 < slots ? soc : nil }
        return SiteDayRecord(
            day: day,
            dayStart: dayStart,
            status: .open,
            fetchedAt: dayStart.addingTimeInterval(Double(slots) * 300),
            solarWh: solar,
            loadWh: load,
            gridWh: grid,
            batteryWh: battery,
            batterySoc: batterySoc
        )
    }

    static func makeTimeline() -> SiteTariffsTimelineResponse {
        let windows = [
            TimePeriodWindowInput(
                touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 16, toMinute: 0,
                buyRate: 0.10, sellRate: 0.04
            ),
            TimePeriodWindowInput(
                touName: .onPeak, fromHour: 16, fromMinute: 0, toHour: 24, toMinute: 0,
                buyRate: 0.35, sellRate: 0.08
            )
        ]
        let period = TariffPeriodDTO(
            periodId: 1, tariffId: 10, name: "Flat Plan", version: 1, source: .manual,
            effectiveFrom: "2026-01-01", effectiveTo: nil, isCurrentToday: true, updatedBy: nil,
            seasons: [
                TariffSeasonInput(
                    name: "All Year", fromMonth: 1, toMonth: 12,
                    weekdayPeriods: windows, weekendPeriods: windows
                )
            ]
        )
        return SiteTariffsTimelineResponse(
            version: 2, siteId: "site-1", timezone: "America/Chicago", currency: "EUR",
            periods: [period], referencePeriods: [], battery: nil, reattribution: nil, holidayDates: [],
            teslaSync: TeslaSyncDTO(
                latestTariffId: nil, latestTariffName: nil, latestUpdatedAt: nil,
                activeManualUpdatedAt: nil, differsFromActiveManual: false,
                syncAvailable: false, syncUnavailableReason: nil, lastSync: nil
            )
        )
    }

    nonisolated static func response(_ request: URLRequest, status: Int) throws -> HTTPURLResponse {
        guard let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: status,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"]
              ) else {
            throw URLError(.badServerResponse)
        }
        return response
    }

    nonisolated static func bodyData(from request: URLRequest) throws -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { throw PWUsageAPIError.invalidResponse }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count < 0 { throw stream.streamError ?? PWUsageAPIError.invalidResponse }
            if count == 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class WidgetRefreshStubURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var _requestHandler: ((URLRequest) throws -> (HTTPURLResponse, Data))?

    static var requestHandler: ((URLRequest) throws -> (HTTPURLResponse, Data))? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _requestHandler
        }
        set {
            lock.lock()
            defer { lock.unlock() }
            _requestHandler = newValue
        }
    }

    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            guard let handler = Self.requestHandler else { throw URLError(.unsupportedURL) }
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
