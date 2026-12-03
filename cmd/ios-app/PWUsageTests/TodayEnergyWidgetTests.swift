import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing
import WidgetKit

@Suite("Today's Energy Widget")
struct TodayEnergyWidgetTests {
    let now = Date(timeIntervalSince1970: 1_792_008_000)
    func snapshot() -> TodayEnergySnapshot {
        TodayEnergySnapshot(siteID: "home", siteName: "Home", timezone: "America/Chicago", fetchedAt: now,
                            energy: TodayEnergy(
                                localDate: TodayEnergySnapshot.localDate(now, timezone: "America/Chicago"),
                                homeKwh: 12, solarKwh: 18, gridNetKwh: -4,
                                batteryNetKwh: -2, energyDataThrough: now))
    }
    @Test func widgetSessionHasBoundedTimeouts() {
        let session = TodayEnergyWidgetRefresh.makeSession()
        defer { session.invalidateAndCancel() }
        #expect(session.configuration.timeoutIntervalForRequest == 8)
        #expect(session.configuration.timeoutIntervalForResource == 12)
        #expect(session.configuration.urlCache == nil)
    }

    @Test func freshAppSnapshotAvoidsNetwork() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        try store.save(snapshot())
        let session = URLSession(configuration: .ephemeral)
        session.invalidateAndCancel()
        let refresh = TodayEnergyWidgetRefresh(origin: URL(string: "https://example.invalid")!,
                                               session: session, store: store)
        #expect(await refresh.load(at: now) == snapshot())
        #expect(!FileManager.default.fileExists(atPath: store.refreshFileURL.path))
    }

    @Test func atomicCacheRoundTripCorruptionAndClear() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        try store.save(snapshot())
        #expect(store.load() == snapshot())
        try Data("invalid".utf8).write(to: store.fileURL)
        #expect(store.load() == nil)
        try store.save(snapshot())
        store.clear()
        #expect(store.load() == nil)
    }

    @Test func todayCostDetailShowsExportCreditsAsPositive() {
        let cost = TodayEnergyCost(netCost: 2.47, importCharges: 3.12, exportCredits: 0.65, currency: "USD")
        #expect(TodayEnergyPresentation.todayCostDetail(cost, locale: Locale(identifier: "en_US"))
            == "Import $3.12 · Export $0.65")
    }

    @MainActor
    @Test func appAndWidgetShareEnergyGlyphsAndDirectionLabels() {
        let tiles = TodayEnergyPresentation.tiles(homeKwh: 12, solarKwh: 18, gridNetKwh: -6, batteryNetKwh: -2,
                                                  compact: true, showsStateOfCharge: true, stateOfCharge: 78)
        #expect(tiles.map(\.title) == ["Home", "Solar", "Grid", "Battery"])
        #expect(tiles.map(\.symbol) == ["house.fill", "sun.max.fill", "powerplug", "battery.75percent"])
        #expect(tiles[2].value == TodayEnergyPresentation.signedEnergy(-6))
        #expect(tiles[2].detail == "Net export")
        #expect(tiles[3].value == TodayEnergyPresentation.signedEnergy(-2))
        #expect(tiles[3].detail == "Net charge")
        #expect(tiles[3].spokenRole == "Battery charge 78 percent")
        #expect(tiles[3].symbolPrefix == "78%")
        let unknown = TodayEnergyPresentation.tiles(homeKwh: 12, solarKwh: 18, gridNetKwh: 6, batteryNetKwh: 2,
                                                    showsStateOfCharge: true)
        #expect(unknown[2].detail == "Net import")
        #expect(unknown[3].detail == "Net discharge")
        #expect(unknown[3].symbol == "battery.0percent")
        #expect(unknown[3].spokenRole == "Battery charge unknown")
        #expect(unknown[3].symbolPrefix == nil)
        let even = TodayEnergyPresentation.tiles(homeKwh: 12, solarKwh: 18, gridNetKwh: 0, batteryNetKwh: 0)
        #expect(even[2].detail == "Even")
        #expect(even[3].detail == "Even")
        let appTiles = TodayEnergyPresentation.tiles(homeKwh: 12, solarKwh: 18, gridNetKwh: -6, batteryNetKwh: -2,
                                                     stateOfCharge: 78)
        #expect(appTiles[3].symbolPrefix == nil)
        let expired = TodayEnergyPreviewFixtures.snapshot(chargeAge: 2 * 3600 + 1)
        #expect(TodayEnergyPresentation.tile(for: .battery, snapshot: expired, at: TodayEnergyPreviewFixtures.date)?
            .symbolPrefix == nil)
    }

    @Test func batteryGlyphChargeBandsMatchApp() {
        for charge in [0.0, 12, 13, 37, 38, 62, 63, 87, 88, 100] {
            #expect(TodayEnergyPresentation.batterySymbol(charge)
                == DashboardPresentation.batterySymbol(powerWatts: 0, stateOfCharge: charge))
        }
        #expect(TodayEnergyPresentation.batterySymbol(nil) == "battery.0percent")
    }

    @MainActor
    @Test func smallWidgetUsesTheSelectedMetric() throws {
        let value = TodayEnergyPreviewFixtures.snapshot()
        let titles = ["Home", "Solar", "Grid", "Battery"]
        let values = ["18.4 kWh", "22.6 kWh", "↑ 2.4 kWh", "↑ 1.8 kWh"]
        for (index, metric) in TodayEnergyMetric.allCases.enumerated() {
            let tile = try #require(
                TodayEnergyPresentation.tile(for: metric, snapshot: value, at: TodayEnergyPreviewFixtures.date)
            )
            #expect(tile.title == titles[index])
            #expect(tile.value == values[index])
        }
        let battery = try #require(
            TodayEnergyPresentation.tile(for: .battery, snapshot: value, at: TodayEnergyPreviewFixtures.date)
        )
        #expect(battery.symbol == "battery.75percent")
        #expect(battery.spokenRole == "Battery charge 78 percent")
    }

    @MainActor
    @Test func smallWidgetNeverShowsPriorDayOrMissingEnergy() {
        let value = TodayEnergyPreviewFixtures.snapshot()
        let nextDay = TodayEnergyPreviewFixtures.date.addingTimeInterval(86400)
        for metric in TodayEnergyMetric.allCases {
            #expect(TodayEnergyPresentation.tile(for: metric, snapshot: nil, at: now) == nil)
            #expect(TodayEnergyPresentation.tile(for: metric, snapshot: value, at: nextDay) == nil)
            #expect(TodayEnergyPresentation.tile(for: metric, snapshot: value, at: TodayEnergyPreviewFixtures.date,
                                                 availability: .missing) == nil)
        }
        let stale = TodayEnergyPreviewFixtures.snapshot(sourceAge: 2 * 3600)
        #expect(stale.availability(at: TodayEnergyPreviewFixtures.date) == .stale)
        #expect(TodayEnergyPresentation.tile(for: .grid, snapshot: stale, at: TodayEnergyPreviewFixtures.date,
                                             availability: .stale)?.title == "Grid")
    }

    @Test func bothWidgetKindsUseSourceExpiryTimelineDates() throws {
        let value = TodayEnergyPreviewFixtures.snapshot()
        let dates = TodayEnergySnapshot.timelineDates(for: value, at: TodayEnergyPreviewFixtures.date)
        #expect(dates.first == TodayEnergyPreviewFixtures.date)
        let energySource = try #require(value.energy.energyDataThrough)
        let chargeSource = try #require(value.batteryStateOfChargeAt)
        let midnight = try #require(value.nextMidnight)
        #expect(dates.contains(energySource.addingTimeInterval(TodayEnergySnapshot.staleAfter + 1)))
        #expect(dates.contains(chargeSource.addingTimeInterval(2 * 3600 + 1)))
        #expect(dates.contains(midnight))
        #expect(TodayEnergySnapshot.timelineDates(for: nil, at: now) == [now])
    }

    @Test func canvasSmallFamilyUsesSingleMetricInsteadOfFourMetricLayout() {
        #expect(TodayEnergyWidgetLayout(family: .systemSmall) == .singleMetric(.home))
        #expect(TodayEnergyWidgetLayout(family: .systemSmall, metric: .battery) == .singleMetric(.battery))
        #expect(TodayEnergyWidgetLayout(family: .systemMedium) == .medium)
        #expect(TodayEnergyWidgetLayout(family: .systemLarge) == .large)
    }

    @MainActor
    @Test func emptyAuthorizationClearsOrphanedWidgetAfterPrivateCacheEviction() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let previousReading = TodayEnergyPreviewFixtures.snapshot()
        try store.save(previousReading)
        #expect(previousReading.availability(at: TodayEnergyPreviewFixtures.date) == .current)

        // The App Group file survives, but the site store is missing at cold launch.
        let missingSiteStore = directory.appendingPathComponent("evicted-site-store.json")
        #expect(!FileManager.default.fileExists(atPath: missingSiteStore.path))
        let siteStore = SiteStore(fileURL: missingSiteStore, widgetStore: store, reloadTimelines: { _ in })
        #expect(siteStore.metadata(siteID: previousReading.siteID) == nil)
        #expect(store.load() != nil)
        siteStore.storeSites([])
        #expect(store.load() == nil)
        #expect(TodayEnergySnapshotStore(fileURL: store.fileURL).load() == nil)
    }

    @MainActor
    @Test func widgetTilesCarrySnapshotSparklines() throws {
        let withFlow = TodayEnergyPreviewFixtures.snapshot()
        let sparklines = withFlow.sparklines
        let expected = [sparklines.home, sparklines.solar, sparklines.grid, sparklines.battery]
        #expect(expected.allSatisfy { $0 != nil })
        let reading = TodayEnergyPreviewFixtures.date
        for compact in [true, false] {
            let tiles = TodayEnergyPresentation.widgetTiles(snapshot: withFlow, at: reading, compact: compact)
            #expect(tiles.map(\.sparkline) == expected)
        }
        for metric in TodayEnergyMetric.allCases {
            let tile = try #require(TodayEnergyPresentation.tile(for: metric, snapshot: withFlow, at: reading))
            #expect(tile.sparkline == expected[metric.index])
        }
        let withoutFlow = TodayEnergyPreviewFixtures.snapshot(flowDay: false)
        #expect(TodayEnergyPresentation.widgetTiles(snapshot: withoutFlow, at: reading, compact: true)
            .allSatisfy { $0.sparkline == nil })
        #expect(TodayEnergyMetric.allCases.allSatisfy {
            TodayEnergyPresentation.tile(for: $0, snapshot: withoutFlow, at: reading)?.sparkline == nil
        })
    }
}
