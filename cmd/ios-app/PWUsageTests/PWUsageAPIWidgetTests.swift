import Foundation
import os
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("Widget fetches today's totals and power without foregrounding the app")
    func widgetRefreshesIndependently() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        // Keep the offline check an hour later within the same UTC day.
        let now = try #require(ISO8601DateFormatter().date(from: "2026-10-20T12:00:00Z"))
        var saved = TodayEnergySnapshot.sample(at: now.addingTimeInterval(-3600))
        saved.energy.homeKwh = 1
        try store.save(saved)

        let recordedPaths = OSAllocatedUnfairLock(initialState: [String]())
        let dayStart = try #require(ISO8601DateFormatter().date(from: "2026-10-20T00:00:00Z"))
        let dayRecord = Self.widgetDayRecord(day: "2026-10-20", dayStart: dayStart, slots: 144, homeWhPerSlot: 250)

        StubURLProtocol.requestHandler = { request in
            let url = try #require(request.url)
            let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
            recordedPaths.withLock { $0.append(components.path) }
            if components.path == "/api/site/preview/days/today/refresh" {
                #expect(request.httpMethod == "POST")
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "UTC", status: "current", unchanged: false, day: dayRecord, etag: "\"etag-1\""
                ))
            }
            #expect(components.path == "/api/site/preview/power")
            #expect(components.queryItems == [URLQueryItem(name: "cached", value: "1")])
            return (try Self.response(request, status: 200), Self.widgetPowerJSON(siteID: "preview", at: now))
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: URL(string: "https://pwusage.test")!,
            session: session,
            store: store
        )
        let updated = await refresher.load(at: now)
        let paths = recordedPaths.withLock { Set($0) }
        #expect(paths == ["/api/site/preview/days/today/refresh", "/api/site/preview/power"])
        #expect(updated?.energy.homeKwh == 36)
        #expect(updated?.stateOfCharge(at: now) == 78)
        #expect(updated?.sparklines.home != nil)
        #expect(store.load() == saved)

        StubURLProtocol.requestHandler = { _ in throw URLError(.notConnectedToInternet) }
        let offline = await refresher.load(at: now.addingTimeInterval(3600))
        #expect(offline?.energy.homeKwh == 36)
        #expect(offline?.availability(at: now.addingTimeInterval(3600)) == .stale)

        store.clear()
        #expect(await refresher.load(at: now) == nil)
    }

    @Test("Widget drops revoked data and discards results after logout or a site change")
    func widgetRejectsInvalidatedSelection() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let saved = TodayEnergySnapshot.sample(at: Date().addingTimeInterval(-3600))
        try store.save(saved)
        let refresher = TodayEnergyWidgetRefresh(
            origin: URL(string: "https://pwusage.test")!,
            session: session,
            store: store
        )
        StubURLProtocol.requestHandler = { request in (try Self.response(request, status: 403), Data()) }
        #expect(await refresher.load(at: .now) == nil)
        StubURLProtocol.requestHandler = { _ in throw URLError(.notConnectedToInternet) }
        #expect(await refresher.load(at: .now) == nil)
        // Simulate sign-out while the extension's network request is in flight.
        StubURLProtocol.requestHandler = { request in
            store.clear()
            return (try Self.response(request, status: 503), Data())
        }
        #expect(await refresher.load(at: .now) == nil)
        try store.save(saved)
        let other = TodayEnergySnapshot(
            siteID: "other",
            siteName: "Other",
            timezone: saved.timezone,
            fetchedAt: saved.fetchedAt,
            energy: saved.energy
        )
        StubURLProtocol.requestHandler = { request in
            try store.save(other)
            return (try Self.response(request, status: 503), Data())
        }
        #expect(await refresher.load(at: .now) == other)
    }

    @Test("Widget uses receipt time for SOC refreshed during its request")
    func widgetDatesNewReadingsAtReceipt() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        try store.save(.sample(at: Date().addingTimeInterval(-3600)))
        // The 12 slots cover the site's first local hour, so pin the site to a zone where it is
        // around noon; in UTC this failed between 00:00 and 01:00 (data dated after "now").
        let now = Date()
        let zone = Self.zoneNearLocalNoon(at: now)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: zone))
        let dayStr = TodayEnergySnapshot.localDate(now, timezone: zone)
        let dayStart = calendar.startOfDay(for: now)
        let dayRecord = Self.widgetDayRecord(day: dayStr, dayStart: dayStart, slots: 12, homeWhPerSlot: 200)

        StubURLProtocol.requestHandler = { request in
            Thread.sleep(forTimeInterval: 0.05)
            // Fractional seconds make the timestamp strictly newer than request start.
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let current = Date()
            let stamp = formatter.string(from: current)
            if request.url?.path.hasSuffix("/days/today/refresh") == true {
                let body = SiteTodayRefreshResponseFixture.json(
                    timeZone: zone,
                    status: "current",
                    unchanged: false,
                    day: dayRecord,
                    etag: "\"etag-receipt\""
                )
                return (try Self.response(request, status: 200), body)
            }
            let body = """
            {"version":1,"siteID":"preview",
             "live":{"solarPower":0,"loadPower":0,"batteryPower":0,"gridPower":0},
             "stateOfCharge":78,"sources":{"liveStatusAt":"\(stamp)","stateOfChargeAt":"\(stamp)"}}
            """
            Thread.sleep(forTimeInterval: 0.005)
            return (try Self.response(request, status: 200), Data(body.utf8))
        }
        let refresher = TodayEnergyWidgetRefresh(
            origin: URL(string: "https://pwusage.test")!,
            session: session,
            store: store
        )
        let result = await refresher.load()
        #expect(result?.energy.homeKwh == 2.4)
        #expect(result?.stateOfCharge(at: .now) == 78)
    }

    @Test("Noon fixture zone puts every UTC hour at local noon")
    func zoneNearLocalNoonCoversEveryHour() throws {
        let midnight = Date(timeIntervalSince1970: 1_796_169_600) // 2026-12-02T00:00:00Z
        for hour in 0 ..< 24 {
            let date = midnight.addingTimeInterval(Double(hour) * 3600 + 180)
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = try #require(TimeZone(identifier: Self.zoneNearLocalNoon(at: date)))
            #expect(calendar.component(.hour, from: date) == 12, "UTC hour \(hour)")
        }
    }

    @Test("Existing app session migrates once and cannot return after sign-out")
    func widgetSessionMigration() throws {
        let legacy = try #require(URLSessionConfiguration.ephemeral.httpCookieStorage)
        let shared = try #require(URLSessionConfiguration.ephemeral.httpCookieStorage)
        let origin = URL(string: "https://pwusage.test")!
        let cookie = try #require(HTTPCookie(properties: [
            .domain: "pwusage.test", .path: "/", .name: "site_auth",
            .value: "existing-session", .expires: Date().addingTimeInterval(3600)
        ]))
        legacy.setCookie(cookie)
        SharedWebSession.migrateSession(for: origin, from: legacy, to: shared)
        #expect(shared.cookies(for: origin)?.first?.value == "existing-session")
        #expect(legacy.cookies(for: origin)?.isEmpty != false)
        shared.cookies?.forEach(shared.deleteCookie)
        SharedWebSession.migrateSession(for: origin, from: legacy, to: shared)
        #expect(shared.cookies(for: origin)?.isEmpty != false)
    }

    @Test("Fresh-install cleanup removes only site_auth cookies from a shared jar")
    func freshInstallCookieClear() throws {
        let storage = try #require(URLSessionConfiguration.ephemeral.httpCookieStorage)
        let siteCookie = try #require(HTTPCookie(properties: [
            .domain: "pwusage.test", .path: "/", .name: "site_auth",
            .value: "previous-session", .expires: Date().addingTimeInterval(3600)
        ]))
        let otherCookie = try #require(HTTPCookie(properties: [.domain: "pwusage.test", .path: "/", .name: "display",
                                                               .value: "compact"]))
        storage.setCookie(siteCookie)
        storage.setCookie(otherCookie)

        SharedWebSession.clearSessionCookies(in: storage)

        let remaining = storage.cookies ?? []
        #expect(!remaining.contains(where: { $0.name == "site_auth" }))
        #expect(remaining.contains(where: { $0.name == "display" }))
    }

    static func widgetPowerJSON(siteID: String, at date: Date, soc: Double = 78) -> Data {
        let stamp = ISO8601DateFormatter().string(from: date)
        return Data("""
        {"version":1,"siteID":"\(siteID)",
         "live":{"solarPower":0,"loadPower":0,"batteryPower":0,"gridPower":0},
         "stateOfCharge":\(soc),"sources":{"liveStatusAt":"\(stamp)","stateOfChargeAt":"\(stamp)"}}
        """.utf8)
    }

    /// An `Etc/GMT±N` zone whose local time at `date` is between 12:00 and 13:00
    /// (`Etc` signs are inverted: `Etc/GMT-3` is UTC+3).
    static func zoneNearLocalNoon(at date: Date) -> String {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = .gmt
        let offsetHours = 12 - utc.component(.hour, from: date)
        if offsetHours == 0 { return "Etc/GMT" }
        return offsetHours > 0 ? "Etc/GMT-\(offsetHours)" : "Etc/GMT+\(-offsetHours)"
    }

    static func widgetDayRecord(
        day: String,
        dayStart: Date,
        slots: Int,
        homeWhPerSlot: Double = 100
    ) -> SiteDayRecord {
        let solar = (0 ..< 288).map { $0 < slots ? 150.0 : nil }
        let load = (0 ..< 288).map { $0 < slots ? homeWhPerSlot : nil }
        let grid = (0 ..< 288).map { $0 < slots ? -50.0 : nil }
        let battery = (0 ..< 288).map { $0 < slots ? 0.0 : nil }
        let soc = (0 ..< 288).map { $0 < slots ? 65.0 : nil }
        return SiteDayRecord(
            day: day,
            dayStart: dayStart,
            status: .open,
            fetchedAt: dayStart.addingTimeInterval(Double(slots) * 300),
            solarWh: solar,
            loadWh: load,
            gridWh: grid,
            batteryWh: battery,
            batterySoc: soc
        )
    }
}

enum SiteTodayRefreshResponseFixture {
    static func json(
        timeZone: String,
        status: String,
        unchanged: Bool,
        day: SiteDayRecord?,
        etag: String?
    ) -> Data {
        let formatter = ISO8601DateFormatter()
        let dayJSON: String = if let day {
            encodeDay(day, formatter: formatter)
        } else {
            "null"
        }
        let etagJSON = etag.map { "\"\($0.replacingOccurrences(of: "\"", with: "\\\""))\"" } ?? "null"
        return Data("""
        {"version":1,"timeZone":"\(timeZone)","status":"\(status)",
         "unchanged":\(unchanged),"day":\(dayJSON),"etag":\(etagJSON)}
        """.utf8)
    }

    private static func encodeDay(_ day: SiteDayRecord, formatter: ISO8601DateFormatter) -> String {
        func series(_ values: [Double?]) -> String {
            "[" + values.map { value in
                guard let value else { return "null" }
                return String(value)
            }.joined(separator: ",") + "]"
        }
        let fetchedAt = day.fetchedAt.map { "\"\(formatter.string(from: $0))\"" } ?? "null"
        return """
        {"day":"\(day.day)","dayStart":"\(formatter.string(from: day.dayStart))",
         "status":"\(day.status.rawValue)","final":\(day.final),"fetchedAt":\(fetchedAt),
         "solarWh":\(series(day.solarWh)),"loadWh":\(series(day.loadWh)),
         "gridWh":\(series(day.gridWh)),"batteryWh":\(series(day.batteryWh)),
         "batterySoc":\(series(day.batterySoc))}
        """
    }
}
