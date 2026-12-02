import Foundation
import os
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Today's Energy Widget Refresh", .serialized)
final class TodayEnergyWidgetRefreshTests {
    let session: URLSession
    let origin = URL(string: "https://pwusage.test")!

    init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [WidgetRefreshStubURLProtocol.self]
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: configuration)
    }

    deinit {
        session.invalidateAndCancel()
        WidgetRefreshStubURLProtocol.requestHandler = nil
    }

    @Test("Refreshes from SiteStore ETag, reuses day on unchanged, and recomputes activeTariff")
    func unchangedReusesSiteStoreDayAndRecomputesTariff() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let seeded = try Self.makeStores(in: dir, includeTariffs: true)
        let (store, siteStoreFile, dayStart) = (seeded.widgetStore, seeded.siteStoreFile, seeded.dayStart)
        var staleSelection = try #require(store.load())
        staleSelection.energy.activeTariff = "Old Plan"
        try store.save(staleSelection)
        let refreshAt = dayStart.addingTimeInterval(16.5 * 3600)
        let recorded = OSAllocatedUnfairLock(initialState: [RecordedWidgetRequest]())

        WidgetRefreshStubURLProtocol.requestHandler = { request in
            recorded.withLock { $0.append(Self.record(request)) }
            if request.url?.path == "/api/site/site-1/days/today/refresh" {
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "America/Chicago", status: "current", unchanged: true, day: nil, etag: "etag-site-1"
                ))
            }
            return (try Self.response(request, status: 200), Self.powerJSON(siteID: "site-1", soc: 84, at: refreshAt))
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: origin, session: session, store: store, siteStoreFile: siteStoreFile, appVersion: "1.0.0+42"
        )
        let snapshot = try #require(await refresher.load(at: refreshAt))
        let requests = recorded.withLock { $0 }
        let todayReq = try #require(requests.first(where: { $0.path == "/api/site/site-1/days/today/refresh" }))
        let powerReq = try #require(requests.first(where: { $0.path == "/api/site/site-1/power" }))
        #expect(todayReq.method == "POST")
        #expect(todayReq.knownEtag == "etag-site-1")
        #expect(todayReq.version == "1.0.0+42")
        #expect(powerReq.method == "GET")
        #expect(powerReq.query == "cached=1")
        #expect(powerReq.version == "1.0.0+42")
        #expect(snapshot.energy.activeTariff == "All Year - Flat Plan")
        #expect(snapshot.stateOfCharge(at: refreshAt) == 84)
        #expect(snapshot.todayCost?.currency == "EUR")
        #expect(snapshot.sparklines.home != nil && snapshot.sparklines.solar != nil)
        #expect(snapshot.sparklines.grid != nil && snapshot.sparklines.battery != nil)
        let tiles = TodayEnergyPresentation.widgetTiles(snapshot: snapshot, at: refreshAt, compact: false)
        #expect(tiles.allSatisfy { $0.sparkline != nil })
    }

    @Test("Updates totals and sparklines on unchanged:false and advances knownEtag")
    func unchangedFalseUpdatesTotalsAndEtag() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let seeded = try Self.makeStores(in: dir, includeTariffs: true)
        let (store, siteStoreFile, dayStart) = (seeded.widgetStore, seeded.siteStoreFile, seeded.dayStart)
        let refreshAt = dayStart.addingTimeInterval(15 * 3600)
        let updatedDay = Self.makeDay(dayStart: dayStart, slots: 180, loadWhPerSlot: 200, soc: 70)
        let seenETags = OSAllocatedUnfairLock(initialState: [String?]())
        let phase = OSAllocatedUnfairLock(initialState: 0)

        WidgetRefreshStubURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/site/site-1/days/today/refresh" {
                seenETags.withLock { $0.append(Self.record(request).knownEtag) }
                let step = phase.withLock { $0 }
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "America/Chicago", status: step == 0 ? "changed" : "current",
                    unchanged: step != 0, day: step == 0 ? updatedDay : nil, etag: "etag-site-2"
                ))
            }
            return (try Self.response(request, status: 200), Self.powerJSON(siteID: "site-1", soc: 79, at: refreshAt))
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: origin, session: session, store: store, siteStoreFile: siteStoreFile
        )
        let first = try #require(await refresher.load(at: refreshAt))
        #expect(abs(first.energy.homeKwh - 36.0) < 1e-9)
        #expect(first.sparklines.home != nil)

        phase.withLock { $0 = 1 }
        let second = try #require(await refresher.load(at: refreshAt.addingTimeInterval(360)))
        #expect(abs(second.energy.homeKwh - 36.0) < 1e-9)
        #expect(seenETags.withLock { $0 } == ["etag-site-1", "etag-site-2"])
    }

    @Test("Falls back to today's latestBatterySoc when /power fails or times out", arguments: ["http500", "timeout"])
    func powerFailureFallsBackToTodaySoc(mode: String) async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let seeded = try Self.makeStores(in: dir, includeTariffs: true)
        let (store, siteStoreFile, dayStart) = (seeded.widgetStore, seeded.siteStoreFile, seeded.dayStart)
        let refreshAt = dayStart.addingTimeInterval(12 * 3600)
        let freshDay = Self.makeDay(dayStart: dayStart, slots: 144, loadWhPerSlot: 150, soc: 63)

        WidgetRefreshStubURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/site/site-1/power" {
                if mode == "timeout" { throw URLError(.timedOut) }
                return (try Self.response(request, status: 500), Data())
            }
            return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                timeZone: "America/Chicago", status: "changed", unchanged: false,
                day: freshDay, etag: "etag-soc-fallback"
            ))
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: origin, session: session, store: store, siteStoreFile: siteStoreFile
        )
        let snapshot = try #require(await refresher.load(at: refreshAt))
        #expect(snapshot.stateOfCharge(at: refreshAt) == 63)
        #expect(abs(snapshot.energy.homeKwh - 21.6) < 1e-9)
        #expect(snapshot.sparklines.battery != nil)
    }

    @Test("Cold widget without cached tariffs still shows totals, SoC, and sparklines")
    func coldWidgetWithoutCachedTariffs() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let seeded = try Self.makeStores(in: dir, includeTariffs: false)
        let (store, siteStoreFile, dayStart) = (seeded.widgetStore, seeded.siteStoreFile, seeded.dayStart)
        let refreshAt = dayStart.addingTimeInterval(12 * 3600)
        let freshDay = Self.makeDay(dayStart: dayStart, slots: 144, loadWhPerSlot: 120, soc: 55)

        WidgetRefreshStubURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/site/site-1/days/today/refresh" {
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "America/Chicago", status: "current", unchanged: false, day: freshDay, etag: "etag-cold"
                ))
            }
            return (try Self.response(request, status: 200), Self.powerJSON(siteID: "site-1", soc: 74, at: refreshAt))
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: origin, session: session, store: store, siteStoreFile: siteStoreFile
        )
        let snapshot = try #require(await refresher.load(at: refreshAt))
        #expect(snapshot.todayCost == nil)
        #expect(snapshot.energy.activeTariff == nil)
        #expect(abs(snapshot.energy.homeKwh - 17.28) < 1e-9)
        #expect(snapshot.stateOfCharge(at: refreshAt) == 74)
        #expect(snapshot.sparklines.home != nil && snapshot.sparklines.solar != nil)
    }

    @Test(
        "Revocation on either endpoint clears offline fallback",
        arguments: [(status: 401, endpoint: "today"), (status: 403, endpoint: "power")]
    )
    func revocationClearsOfflineFallback(status: Int, endpoint: String) async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let seeded = try Self.makeStores(in: dir, includeTariffs: true)
        let (store, siteStoreFile, dayStart) = (seeded.widgetStore, seeded.siteStoreFile, seeded.dayStart)
        let refreshAt = dayStart.addingTimeInterval(12 * 3600)

        WidgetRefreshStubURLProtocol.requestHandler = { request in
            let isToday = request.url?.path == "/api/site/site-1/days/today/refresh"
            if (endpoint == "today" && isToday) || (endpoint == "power" && !isToday) {
                return (try Self.response(request, status: status), Data())
            }
            if isToday {
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "America/Chicago", status: "current", unchanged: true, day: nil, etag: "etag-site-1"
                ))
            }
            return (try Self.response(request, status: 200), Self.powerJSON(siteID: "site-1", soc: 70, at: refreshAt))
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: origin, session: session, store: store, siteStoreFile: siteStoreFile
        )
        #expect(await refresher.load(at: refreshAt) == nil)
        WidgetRefreshStubURLProtocol.requestHandler = { _ in throw URLError(.notConnectedToInternet) }
        #expect(await refresher.load(at: refreshAt.addingTimeInterval(600)) == nil)
    }

    @Test("Ignores late widget completion after site switch")
    func ignoresLateWriteAfterSiteSwitch() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let seeded = try Self.makeStores(in: dir, includeTariffs: true)
        let (store, siteStoreFile, dayStart) = (seeded.widgetStore, seeded.siteStoreFile, seeded.dayStart)
        let refreshAt = dayStart.addingTimeInterval(12 * 3600)
        let switched = Self.otherSiteSnapshot(at: refreshAt)
        let mutated = OSAllocatedUnfairLock(initialState: false)

        WidgetRefreshStubURLProtocol.requestHandler = { request in
            mutated.withLock { didMutate in
                guard !didMutate else { return }
                didMutate = true
                try? store.save(switched)
            }
            if request.url?.path == "/api/site/site-1/days/today/refresh" {
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "America/Chicago", status: "current", unchanged: true, day: nil, etag: "etag-site-1"
                ))
            }
            return (try Self.response(request, status: 500), Data())
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: origin, session: session, store: store, siteStoreFile: siteStoreFile
        )
        #expect(await refresher.load(at: refreshAt) == switched)
        #expect(store.load() == switched)
        #expect(!FileManager.default.fileExists(atPath: store.refreshFileURL.path))
    }

    @Test("Ignores late widget completion after sign-out")
    func ignoresLateWriteAfterSignOut() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let seeded = try Self.makeStores(in: dir, includeTariffs: true)
        let (store, siteStoreFile, dayStart) = (seeded.widgetStore, seeded.siteStoreFile, seeded.dayStart)
        let refreshAt = dayStart.addingTimeInterval(12 * 3600)
        let cleared = OSAllocatedUnfairLock(initialState: false)

        WidgetRefreshStubURLProtocol.requestHandler = { request in
            cleared.withLock { didClear in
                guard !didClear else { return }
                didClear = true
                store.clear()
            }
            if request.url?.path == "/api/site/site-1/days/today/refresh" {
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "America/Chicago", status: "current", unchanged: true, day: nil, etag: "etag-site-1"
                ))
            }
            return (try Self.response(request, status: 500), Data())
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: origin, session: session, store: store, siteStoreFile: siteStoreFile
        )
        #expect(await refresher.load(at: refreshAt) == nil)
        #expect(store.load() == nil)
        #expect(!FileManager.default.fileExists(atPath: store.refreshFileURL.path))
    }

    @Test("Drops yesterday's knownEtag across site-local midnight")
    func dropsYesterdayEtagAtMidnight() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let seeded = try Self.makeStores(in: dir, includeTariffs: true)
        let (store, siteStoreFile, dayStart) = (seeded.widgetStore, seeded.siteStoreFile, seeded.dayStart)
        let nextDay = dayStart.addingTimeInterval(24.5 * 3600)
        let nextDayRecord = Self.makeDay(
            dayStart: dayStart.addingTimeInterval(24 * 3600),
            day: "2026-10-15",
            slots: 6,
            loadWhPerSlot: 100,
            soc: 60
        )
        let seenETags = OSAllocatedUnfairLock(initialState: [String?]())

        WidgetRefreshStubURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/site/site-1/days/today/refresh" {
                seenETags.withLock { $0.append(Self.record(request).knownEtag) }
                return (try Self.response(request, status: 200), SiteTodayRefreshResponseFixture.json(
                    timeZone: "America/Chicago", status: "changed", unchanged: false,
                    day: nextDayRecord, etag: "etag-next-day"
                ))
            }
            return (try Self.response(request, status: 500), Data())
        }

        let refresher = TodayEnergyWidgetRefresh(
            origin: origin, session: session, store: store, siteStoreFile: siteStoreFile
        )
        let snapshot = try #require(await refresher.load(at: nextDay))
        #expect(seenETags.withLock { $0 } == [nil])
        #expect(snapshot.energy.localDate == "2026-10-15")
    }
}
