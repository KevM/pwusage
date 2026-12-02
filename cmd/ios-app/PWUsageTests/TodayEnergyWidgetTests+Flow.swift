import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension TodayEnergyWidgetTests {
    @MainActor
    @Test func widgetSnapshotCarriesTodayFlowDay() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let cache = try selectedWidgetCache(store: store, directory: directory)
        let day = flowDay(dayStart: todayStart, day: "2026-10-14")
        cache.storeTodayFlow(day, forecast: [forecastInterval(from: todayStart, hours: 12)], siteID: "home")
        #expect(store.load()?.flowDay == day)
        #expect(store.load()?.solarForecast?.count == 1)
    }

    @MainActor
    @Test func widgetForecastIsTrimmedToSiteDay() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let cache = try selectedWidgetCache(store: store, directory: directory)
        let day = flowDay(dayStart: todayStart, day: "2026-10-14")
        let yesterday = forecastInterval(from: todayStart, hours: -12)
        let today = forecastInterval(from: todayStart, hours: 12)
        cache.storeTodayFlow(day, forecast: [yesterday, today], siteID: "home")
        #expect(store.load()?.solarForecast == [today])
        cache.storeTodayFlow(day, forecast: [yesterday], siteID: "home")
        #expect(store.load()?.solarForecast == nil)
    }

    @MainActor
    @Test func widgetForecastKeepsIntervalsStraddlingMidnight() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let cache = try selectedWidgetCache(store: store, directory: directory)
        let day = flowDay(dayStart: todayStart, day: "2026-10-14")
        let hour: TimeInterval = 3600
        let startsBefore = SolarForecastInterval(periodStart: todayStart.addingTimeInterval(-hour / 2),
                                                 periodEnd: todayStart.addingTimeInterval(hour / 2), powerKw: 1)
        let endsAfter = SolarForecastInterval(periodStart: todayStart.addingTimeInterval(23.5 * hour),
                                              periodEnd: todayStart.addingTimeInterval(24.5 * hour), powerKw: 2)
        let endsAtStart = forecastInterval(from: todayStart, hours: -1)
        let startsAtEnd = forecastInterval(from: todayStart, hours: 24)
        cache.storeTodayFlow(day, forecast: [endsAtStart, startsBefore, endsAfter, startsAtEnd], siteID: "home")
        #expect(store.load()?.solarForecast == [startsBefore, endsAfter])
    }

    @MainActor
    @Test func widgetForecastUsesTheTwentyFiveHourDstDay() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let cache = DashboardCache(fileURL: directory.appendingPathComponent("app.json"), widgetStore: store,
                                   now: { now }, reloadTimelines: { _ in })
        cache.storeSites([MobileSite(id: "home", name: "Home", utility: "Utility")])
        cache.storeLive(try liveFixture(at: now, localDate: "2026-11-01"), at: now)
        cache.selectWidgetSite("home")
        // America/Chicago falls back on 2026-11-01: local midnight is 05:00 UTC and the day lasts 25 hours.
        let dayStart = Date(timeIntervalSince1970: 1_793_509_200)
        let lastHour = forecastInterval(from: dayStart, hours: 24)
        let nextDay = forecastInterval(from: dayStart, hours: 25)
        let before = forecastInterval(from: dayStart, hours: -1)
        cache.storeTodayFlow(flowDay(dayStart: dayStart, day: "2026-11-01"),
                             forecast: [before, lastHour, nextDay], siteID: "home")
        #expect(store.load()?.solarForecast == [lastHour])
    }

    @MainActor
    @Test func widgetDropsFlowDayFromAnotherDay() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let cache = try selectedWidgetCache(store: store, directory: directory)
        let yesterday = flowDay(dayStart: todayStart.addingTimeInterval(-86400), day: "2026-10-13")
        cache.storeTodayFlow(yesterday, forecast: [], siteID: "home")
        #expect(store.load()?.flowDay == nil)
        #expect(store.load()?.siteID == "home")
    }

    @MainActor
    @Test func widgetFlowDoesNotFollowASiteSwitch() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let cache = try selectedWidgetCache(store: store, directory: directory)
        cache.storeTodayFlow(flowDay(dayStart: todayStart, day: "2026-10-14"),
                             forecast: [forecastInterval(from: todayStart, hours: 12)], siteID: "home")
        #expect(store.load()?.flowDay != nil)
        // Same local day for the other site, so only the site change can keep the old curve out.
        cache.storeSites([MobileSite(id: "home", name: "Home", utility: "Utility"),
                          MobileSite(id: "other", name: "Other", utility: "Utility")])
        cache.storeLive(try liveFixture(at: now, siteID: "other"), at: now)
        cache.selectWidgetSite("other")
        #expect(store.load()?.siteID == "other")
        #expect(store.load()?.flowDay == nil)
        #expect(store.load()?.solarForecast == nil)
    }

    @MainActor
    @Test func coldLaunchFlowDoesNotWipeTheWidgetFile() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let existing = TodayEnergyPreviewFixtures.snapshot()
        try store.save(existing)
        var reloads = 0
        // An unverified launch restores the cache but never selects a widget site.
        let cache = DashboardCache(fileURL: directory.appendingPathComponent("evicted.json"), widgetStore: store,
                                   now: { now }, reloadTimelines: { _ in reloads += 1 })
        cache.storeTodayFlow(flowDay(dayStart: todayStart, day: "2026-10-14"),
                             forecast: [forecastInterval(from: todayStart, hours: 12)], siteID: "home")
        #expect(store.load() == existing)
        #expect(reloads == 0)
    }

    @MainActor
    @Test func selectingTheFlowsSitePublishesTheLoadedCurve() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let cache = DashboardCache(fileURL: directory.appendingPathComponent("app.json"), widgetStore: store,
                                   now: { now }, reloadTimelines: { _ in })
        cache.storeSites([MobileSite(id: "home", name: "Home", utility: "Utility")])
        cache.storeLive(try liveFixture(at: now), at: now)
        let day = flowDay(dayStart: todayStart, day: "2026-10-14")
        cache.storeTodayFlow(day, forecast: [], siteID: "home")
        #expect(store.load() == nil)
        cache.selectWidgetSite("home")
        #expect(store.load()?.flowDay == day)
    }

    @MainActor
    @Test func clearDropsTodayFlowFromMemory() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let cache = try selectedWidgetCache(store: store, directory: directory)
        cache.storeTodayFlow(flowDay(dayStart: todayStart, day: "2026-10-14"),
                             forecast: [forecastInterval(from: todayStart, hours: 12)], siteID: "home")
        cache.clear()
        #expect(store.load() == nil)
        cache.storeSites([MobileSite(id: "home", name: "Home", utility: "Utility")])
        cache.storeLive(try liveFixture(at: now), at: now)
        cache.selectWidgetSite("home")
        #expect(store.load()?.flowDay == nil)
        #expect(store.load()?.solarForecast == nil)
    }

    /// The live fixture's site and day: America/Chicago, 2026-10-14, which starts at 05:00 UTC (CDT).
    var todayStart: Date { Date(timeIntervalSince1970: 1_791_954_000) }

    func flowDay(dayStart: Date, day: String) -> EnergyFlowDay {
        let slots = [Float?](repeating: 1, count: 12)
        return EnergyFlowDay(day: day, dayStart: dayStart, solarWh: slots, loadWh: slots, gridWh: slots,
                             batteryWh: slots, batterySoc: slots)
    }

    func forecastInterval(from start: Date, hours: Int) -> SolarForecastInterval {
        let periodStart = start.addingTimeInterval(TimeInterval(hours) * 3600)
        return SolarForecastInterval(periodStart: periodStart, periodEnd: periodStart.addingTimeInterval(3600),
                                     powerKw: 3)
    }

    /// A cache whose widget site is "home" with a live reading at `now`, so flow data can be published.
    @MainActor
    func selectedWidgetCache(store: TodayEnergySnapshotStore, directory: URL) throws -> DashboardCache {
        let cache = DashboardCache(fileURL: directory.appendingPathComponent("app.json"), widgetStore: store,
                                   now: { now }, reloadTimelines: { _ in })
        cache.storeSites([MobileSite(id: "home", name: "Home", utility: "Utility")])
        cache.storeLive(try liveFixture(at: now), at: now)
        cache.selectWidgetSite("home")
        return cache
    }

    /// Decodes the live payload the widget cache stores for the tracking test.
    func liveFixture(at now: Date, siteID: String = "home",
                     localDate: String = "2026-10-14") throws -> MobileLiveResponse {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        if let key = CodingUserInfoKey.pwusageCurrentDate { decoder.userInfo[key] = now }
        let json = """
        {"version":1,"site":{"id":"\(siteID)","name":"Home","timezone":"America/Chicago","localDate":"\(localDate)"},
         "live":{"solarPower":1000,"loadPower":2000,"batteryPower":500,"gridPower":500},
         "today":{"homeKwh":12,"solarKwh":18,"gridNetKwh":-6,"batteryNetKwh":-2},"todayComplete":true,
         "activeTariff":"Off peak","stateOfCharge":78,
         "todayCost":{"netCost":2.47,"importCharges":3.12,"exportCredits":0.65,"currency":"EUR"},
         "sources":{"liveStatusAt":"2026-10-14T19:55:00Z","energyDataThrough":"2026-10-14T19:55:00Z",
         "stateOfChargeAt":"2026-10-14T19:55:00Z"}}
        """
        return try decoder.decode(MobileLiveResponse.self, from: Data(json.utf8))
    }
}
