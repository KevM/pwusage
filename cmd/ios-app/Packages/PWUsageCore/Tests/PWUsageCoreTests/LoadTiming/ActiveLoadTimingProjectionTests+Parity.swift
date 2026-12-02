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

    @Test("Converts exclusive outlook.observedThrough to inclusive last-sample watermark")
    func convertsExclusiveOutlookObservedThroughToInclusiveWatermark() throws {
        let cycleStart = try Self.denverTime(2026, 6, 1)
        let cycleEnd = try Self.denverTime(2026, 7, 1)
        let dayStart = try Self.denverTime(2026, 6, 10)
        // Bill contains samples through 12:00, so server reports outlook.observedThrough = 12:05.
        // A concurrent import pushed sources.energyDataThrough to 12:10.
        let observedThrough = try Self.denverTime(2026, 6, 10, hour: 12, minute: 5)
        let racedLatest = try Self.denverTime(2026, 6, 10, hour: 12, minute: 10)
        let bill = MobileBillResponse(
            version: 1,
            site: MobileBillResponse.Site(id: "site-1", name: "Home", timezone: "America/Denver"),
            currentBill: MobileBillResponse.Bill(
                estimatedCost: 0, currency: "USD", cycleStart: cycleStart, cycleEnd: cycleEnd,
                periods: [Period(tariffName: "Xcel TOU", periodName: "OFF_PEAK", netGridKwh: -2.0, cost: -0.08)]
            ),
            loadTiming: nil,
            tariffReattribution: nil,
            sources: MobileBillResponse.Sources(calculatedAt: cycleStart, energyDataThrough: racedLatest),
            outlook: BillOutlookHistory(
                points: [], observedThrough: observedThrough, complete: true, tariffTimeline: []
            ),
            revision: nil
        )
        var gridWh = [Double?](repeating: nil, count: 288)
        // Slot 144 (12:00) is already in the bill; slot 145 (12:05) is NEW (+3 kWh import).
        gridWh[144] = 9_000
        gridWh[145] = 3_000
        let today = SiteDayRecord(
            day: "2026-06-10", dayStart: dayStart, status: .open, fetchedAt: nil,
            solarWh: [Double?](repeating: nil, count: 288), gridWh: gridWh
        )
        let timing = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(
                from: Self.makeTimeline(), bill: bill, today: today,
                at: try Self.denverTime(2026, 6, 10, hour: 12, minute: 15)
            )
        )
        // +2.0 kWh (bill through 12:00) - 3.0 kWh (12:05 slot) = -1.0 kWh -> buy
        // (slot 145 included, slot 144 not double-counted).
        #expect(timing.basis == "buy")
        #expect(abs((timing.balanceKwh ?? 0) - -1.0) < 1e-9)
    }
}
