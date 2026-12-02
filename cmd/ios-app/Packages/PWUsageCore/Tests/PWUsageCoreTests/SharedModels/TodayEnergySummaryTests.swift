import Foundation
@testable import PWUsageCore
import Testing

@Suite("Today Energy Summary")
struct TodayEnergySummaryTests {
    private static let dayStart = Date(timeIntervalSince1970: 1_792_000_000)

    @Test("Sums normal day slots, sign conventions, and energyDataThrough")
    func sumsNormalDay() {
        let day = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .open,
            fetchedAt: Self.dayStart.addingTimeInterval(900),
            solarWh: [1_000, 500, nil],
            loadWh: [400, 600, nil],
            gridWh: [-600, 100, nil],
            batteryWh: [200, -100, nil],
            batterySoc: [70, 74, nil]
        )

        let summary = TodayEnergySummary(day: day)
        #expect(abs(summary.solarKwh - 1.5) < 1e-9)
        #expect(abs(summary.homeKwh - 1.0) < 1e-9)
        #expect(abs(summary.gridNetKwh - -0.5) < 1e-9)
        #expect(abs(summary.importKwh - 0.1) < 1e-9)
        #expect(abs(summary.exportKwh - 0.6) < 1e-9)
        // Stored batteryWh is +charge/-discharge; summary batteryNetKwh is +discharge/-charge.
        #expect(abs(summary.batteryNetKwh - -0.1) < 1e-9)
        #expect(summary.todayComplete)
        #expect(summary.energyDataThrough == Self.dayStart.addingTimeInterval(300))
        #expect(summary.latestBatterySoc == 74)
        #expect(summary.latestBatterySocAt == Self.dayStart.addingTimeInterval(300))
        #expect(summary.todayTotals == MobileLiveResponse.Today(
            homeKwh: summary.homeKwh,
            solarKwh: summary.solarKwh,
            gridNetKwh: summary.gridNetKwh,
            batteryNetKwh: summary.batteryNetKwh
        ))
    }

    @Test("Even battery day yields +0.0 rather than -0.0")
    func evenBatteryDayIsPositiveZero() {
        let day = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [100],
            loadWh: [100],
            gridWh: [0],
            batteryWh: [0]
        )
        let summary = TodayEnergySummary(day: day)
        #expect(summary.batteryNetKwh == 0)
        #expect(summary.batteryNetKwh.sign == .plus)
    }

    @Test("Handles empty and missing days")
    func handlesEmptyAndMissingDays() {
        let empty = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .empty,
            fetchedAt: nil,
            solarWh: [nil, nil],
            loadWh: [nil, nil],
            gridWh: [nil, nil],
            batteryWh: [nil, nil],
            batterySoc: [nil, nil]
        )
        let emptySummary = TodayEnergySummary(day: empty)
        #expect(emptySummary.homeKwh == 0)
        #expect(emptySummary.solarKwh == 0)
        #expect(emptySummary.gridNetKwh == 0)
        #expect(emptySummary.batteryNetKwh == 0)
        #expect(emptySummary.energyDataThrough == nil)
        #expect(emptySummary.latestBatterySoc == nil)
        #expect(emptySummary.latestBatterySocAt == nil)
        #expect(emptySummary.todayComplete)

        let missing = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .missing,
            fetchedAt: nil,
            solarWh: []
        )
        let missingSummary = TodayEnergySummary(day: missing)
        #expect(missingSummary.homeKwh == 0)
        #expect(missingSummary.energyDataThrough == nil)
        #expect(!missingSummary.todayComplete)
    }

    @Test("Flags partial and gapped days as incomplete while keeping trailing open slots complete")
    func handlesPartialAndGappedDays() {
        let gappedSlots = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [100, nil, 200, nil],
            loadWh: [100, nil, 200, nil],
            gridWh: [0, nil, 0, nil],
            batteryWh: [0, nil, 0, nil]
        )
        let gappedSummary = TodayEnergySummary(day: gappedSlots)
        #expect(!gappedSummary.todayComplete)
        #expect(gappedSummary.energyDataThrough == Self.dayStart.addingTimeInterval(2 * 300))
        #expect(abs(gappedSummary.solarKwh - 0.3) < 1e-9)

        let serverGapped = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .gapped,
            fetchedAt: nil,
            solarWh: [100, 200],
            loadWh: [100, 200],
            gridWh: [0, 0],
            batteryWh: [0, 0]
        )
        #expect(!TodayEnergySummary(day: serverGapped).todayComplete)
    }

    @Test("Computes DST 23h spring-forward and 25h fall-back slot timestamps accurately")
    func handlesDstDayLengths() throws {
        var calendar = Calendar(identifier: .gregorian)
        let zone = try #require(TimeZone(identifier: "America/Chicago"))
        calendar.timeZone = zone

        // Spring-forward: 2026-03-08 has 23 hours = 276 slots.
        let springStart = try #require(calendar.date(from: DateComponents(year: 2026, month: 3, day: 8)))
        let springDay = SiteDayRecord(
            day: "2026-03-08",
            dayStart: springStart,
            status: .complete,
            final: true,
            fetchedAt: nil,
            solarWh: Array(repeating: 10, count: 276),
            loadWh: Array(repeating: 20, count: 276),
            gridWh: Array(repeating: 10, count: 276),
            batteryWh: Array(repeating: 0, count: 276),
            batterySoc: Array(repeating: 55, count: 276)
        )
        let springSummary = TodayEnergySummary(day: springDay)
        #expect(abs(springSummary.solarKwh - 2.76) < 1e-9)
        #expect(abs(springSummary.homeKwh - 5.52) < 1e-9)
        #expect(springSummary.energyDataThrough == springStart.addingTimeInterval(275 * 300))
        #expect(springSummary.latestBatterySocAt == springStart.addingTimeInterval(275 * 300))

        // Fall-back: 2026-11-01 has 25 hours = 300 slots.
        let fallStart = try #require(calendar.date(from: DateComponents(year: 2026, month: 11, day: 1)))
        let fallDay = SiteDayRecord(
            day: "2026-11-01",
            dayStart: fallStart,
            status: .complete,
            final: true,
            fetchedAt: nil,
            solarWh: Array(repeating: 10, count: 300),
            loadWh: Array(repeating: 20, count: 300),
            gridWh: Array(repeating: -5, count: 300),
            batteryWh: Array(repeating: 5, count: 300),
            batterySoc: Array(repeating: 62, count: 300)
        )
        let fallSummary = TodayEnergySummary(day: fallDay)
        #expect(abs(fallSummary.solarKwh - 3.0) < 1e-9)
        #expect(abs(fallSummary.gridNetKwh - -1.5) < 1e-9)
        #expect(abs(fallSummary.batteryNetKwh - -1.5) < 1e-9)
        #expect(fallSummary.energyDataThrough == fallStart.addingTimeInterval(299 * 300))
    }

    @Test("Validates fallback SoC against the two-hour freshness window and ignores out-of-range values")
    func validatesFallbackSoc() {
        let day = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [100, 100, 100],
            batterySoc: [60, 105, nil]
        )
        let summary = TodayEnergySummary(day: day)
        // Slot 1 (105) is out of range, so slot 0 (60 at dayStart) is the latest valid SoC.
        #expect(summary.latestBatterySoc == 60)
        #expect(summary.latestBatterySocAt == Self.dayStart)
        #expect(summary.batteryStateOfCharge(at: Self.dayStart.addingTimeInterval(2 * 3600)) == 60)
        #expect(summary.batteryStateOfCharge(at: Self.dayStart.addingTimeInterval(2 * 3600 + 1)) == nil)
    }

    @Test("Produces matching summary from EnergyFlowDay")
    func matchesEnergyFlowDay() throws {
        let record = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [250, 500],
            loadWh: [100, 200],
            gridWh: [-150, -300],
            batteryWh: [50, -25],
            batterySoc: [40, 45]
        )
        let flowDay = try #require(EnergyFlowDay(record: record))
        #expect(TodayEnergySummary(flowDay: flowDay) == TodayEnergySummary(day: record))
    }

    @Test("Uses day.totals for energy amounts when off-grid samples are absent from 5-minute slots")
    func usesServerTotalsForOffGridReadings() {
        let day = SiteDayRecord(
            day: "2026-10-14",
            dayStart: Self.dayStart,
            status: .open,
            fetchedAt: Self.dayStart.addingTimeInterval(600),
            totals: DayEnergyTotals(
                solarWh: 3_200,
                loadWh: 1_500,
                importWh: 400,
                exportWh: 1_900,
                chargeWh: 800,
                dischargeWh: 200
            ),
            solarWh: [nil, nil, 1_000],
            loadWh: [nil, nil, 500],
            gridWh: [nil, nil, -500],
            batteryWh: [nil, nil, 0],
            batterySoc: [nil, nil, 72]
        )

        let summary = TodayEnergySummary(day: day)
        #expect(summary.solarKwh == 3.2)
        #expect(summary.homeKwh == 1.5)
        #expect(summary.importKwh == 0.4)
        #expect(summary.exportKwh == 1.9)
        #expect(abs(summary.gridNetKwh - -1.5) < 1e-9)
        #expect(abs(summary.batteryNetKwh - -0.6) < 1e-9)
        // Coverage and SoC still come from the 5-minute slot arrays.
        #expect(!summary.todayComplete)
        #expect(summary.energyDataThrough == Self.dayStart.addingTimeInterval(2 * 300))
        #expect(summary.latestBatterySoc == 72)
    }
}
