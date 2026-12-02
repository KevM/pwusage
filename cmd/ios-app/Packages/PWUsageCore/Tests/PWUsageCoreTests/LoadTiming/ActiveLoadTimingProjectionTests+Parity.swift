import Foundation
@testable import PWUsageCore
import Testing

extension ActiveLoadTimingProjectionTests {
    @Test("Matches Tesla schedule labels like Peak against bill-summary cycle banks")
    func matchesTeslaPeriodLabels() throws {
        let cycleStart = try Self.denverTime(2026, 6, 1)
        let cycleEnd = try Self.denverTime(2026, 7, 1)
        let now = try Self.denverTime(2026, 6, 10, hour: 17)
        let bill = Self.makeBill(
            cycleStart: cycleStart, cycleEnd: cycleEnd, through: now,
            periods: [Period(tariffName: "Xcel TOU", periodName: "Peak", netGridKwh: -6.0, cost: -0.30)]
        )
        let fallback = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(from: Self.makeTimeline(), bill: bill, at: now)
        )
        #expect(fallback.basis == "sell")
        #expect(fallback.balanceKwh == 6.0)
        #expect(fallback.marginalCost == 0.05)

        let peakWindow = [TimePeriodWindowInput(
            touName: .onPeak, periodKey: "Peak", fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0,
            buyRate: 0.32, sellRate: 0.05
        )]
        let explicit = TariffPeriodDTO(
            periodId: 1, tariffId: 101, name: "Xcel TOU", version: 1, source: .tesla,
            effectiveFrom: "2026-01-01", effectiveTo: nil, isCurrentToday: true, updatedBy: nil,
            seasons: [TariffSeasonInput(
                name: "Summer", fromMonth: 1, toMonth: 12,
                weekdayPeriods: peakWindow, weekendPeriods: peakWindow
            )]
        )
        let keyed = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(
                from: Self.makeTimeline(periods: [explicit]), bill: bill, at: now
            )
        )
        #expect(keyed.periodName == "Peak")
        #expect(keyed.basis == "sell")
        #expect(keyed.balanceKwh == 6.0)
    }

    @Test("Skips merging today delta when bill watermark cannot be verified")
    func skipsTodayMergeWhenWatermarkUnverified() throws {
        let cycleStart = try Self.denverTime(2026, 6, 1)
        let cycleEnd = try Self.denverTime(2026, 7, 1)
        let dayStart = try Self.denverTime(2026, 6, 10)
        let advertisedThrough = try Self.denverTime(2026, 6, 10, hour: 12, minute: 0)
        let unverifiedBill = Self.makeBill(
            cycleStart: cycleStart, cycleEnd: cycleEnd, through: advertisedThrough,
            periods: [Period(tariffName: "Xcel TOU", periodName: "OFF_PEAK", netGridKwh: -2.0, cost: -0.08)],
            revision: nil
        )
        var gridWh = [Double?](repeating: nil, count: 288)
        gridWh[145] = 5_000
        let today = SiteDayRecord(
            day: "2026-06-10", dayStart: dayStart, status: .open, fetchedAt: nil,
            solarWh: [Double?](repeating: nil, count: 288), gridWh: gridWh
        )
        let timing = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(
                from: Self.makeTimeline(), bill: unverifiedBill, today: today,
                at: try Self.denverTime(2026, 6, 10, hour: 12, minute: 10)
            )
        )
        #expect(timing.basis == "sell")
        #expect(timing.balanceKwh == 2.0)
        #expect(timing.energyDataThrough == advertisedThrough)
    }
}
