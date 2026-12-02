import Foundation
@testable import PWUsageCore
import Testing

@Suite("Active Load Timing Projection")
struct ActiveLoadTimingProjectionTests {
    private static let denver = TimeZone(identifier: "America/Denver") ?? .gmt

    private static func makeDefaultPeriod(
        offPeakBuy: Double,
        offPeakSell: Double,
        onPeakBuy: Double,
        onPeakSell: Double
    ) -> TariffPeriodDTO {
        let weekday = [
            TimePeriodWindowInput(
                touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 16, toMinute: 0,
                buyRate: offPeakBuy, sellRate: offPeakSell
            ),
            TimePeriodWindowInput(
                touName: .onPeak, fromHour: 16, fromMinute: 0, toHour: 21, toMinute: 0,
                buyRate: onPeakBuy, sellRate: onPeakSell
            ),
            TimePeriodWindowInput(
                touName: .offPeak, fromHour: 21, fromMinute: 0, toHour: 24, toMinute: 0,
                buyRate: offPeakBuy, sellRate: offPeakSell
            )
        ]
        let weekend = [
            TimePeriodWindowInput(
                touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0,
                buyRate: offPeakBuy, sellRate: offPeakSell
            )
        ]
        return TariffPeriodDTO(
            periodId: 1,
            tariffId: 101,
            name: "Xcel TOU",
            version: 1,
            source: .tesla,
            effectiveFrom: "2026-01-01",
            effectiveTo: nil,
            isCurrentToday: true,
            updatedBy: nil,
            seasons: [
                TariffSeasonInput(
                    name: "Summer",
                    fromMonth: 1,
                    toMonth: 12,
                    weekdayPeriods: weekday,
                    weekendPeriods: weekend
                )
            ]
        )
    }

    static func makeTimeline(
        offPeakBuy: Double = 0.11,
        offPeakSell: Double = 0.04,
        onPeakBuy: Double = 0.32,
        onPeakSell: Double = 0.05,
        periods: [TariffPeriodDTO]? = nil
    ) -> SiteTariffsTimelineResponse {
        let resolvedPeriods = periods ?? [
            makeDefaultPeriod(
                offPeakBuy: offPeakBuy,
                offPeakSell: offPeakSell,
                onPeakBuy: onPeakBuy,
                onPeakSell: onPeakSell
            )
        ]
        return SiteTariffsTimelineResponse(
            version: 2,
            siteId: "site-1",
            timezone: "America/Denver",
            currency: "USD",
            periods: resolvedPeriods,
            referencePeriods: [],
            battery: nil,
            reattribution: nil,
            holidayDates: [],
            teslaSync: TeslaSyncDTO(
                latestTariffId: nil,
                latestTariffName: nil,
                latestUpdatedAt: nil,
                activeManualUpdatedAt: nil,
                differsFromActiveManual: false,
                syncAvailable: false,
                syncUnavailableReason: nil,
                lastSync: nil
            )
        )
    }

    static func makeBill(
        cycleStart: Date,
        cycleEnd: Date,
        through: Date?,
        periods: [Period],
        revision: String? = "rev-verified"
    ) -> MobileBillResponse {
        MobileBillResponse(
            version: 1,
            site: MobileBillResponse.Site(id: "site-1", name: "Home", timezone: "America/Denver"),
            currentBill: MobileBillResponse.Bill(
                estimatedCost: 0,
                currency: "USD",
                cycleStart: cycleStart,
                cycleEnd: cycleEnd,
                periods: periods
            ),
            loadTiming: nil,
            tariffReattribution: nil,
            sources: MobileBillResponse.Sources(calculatedAt: cycleStart, energyDataThrough: through),
            revision: revision
        )
    }

    static func denverTime(
        _ year: Int,
        _ month: Int,
        _ day: Int,
        hour: Int = 0,
        minute: Int = 0
    ) throws -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = denver
        return try #require(calendar.date(
            from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute)
        ))
    }

    @Test("Formats active tariff label and returns nil when no tariff covers now")
    func activeTariffLabel() throws {
        let now = try Self.denverTime(2026, 6, 10, hour: 12)
        #expect(ActiveLoadTimingProjection.activeTariffLabel(from: Self.makeTimeline(), at: now) == "Summer - Xcel TOU")
        #expect(ActiveLoadTimingProjection.activeTariffLabel(from: Self.makeTimeline(periods: []), at: now) == nil)
    }

    @Test("Derives sell, buy, and neutral load timing bases from cycle balances")
    func derivesSellBuyAndNeutralBases() throws {
        let cycleStart = try Self.denverTime(2026, 6, 1)
        let cycleEnd = try Self.denverTime(2026, 7, 1)
        let now = try Self.denverTime(2026, 6, 10, hour: 12)
        let through = try Self.denverTime(2026, 6, 10, hour: 11, minute: 55)
        let timeline = Self.makeTimeline()

        let sellBill = Self.makeBill(
            cycleStart: cycleStart, cycleEnd: cycleEnd, through: through,
            periods: [Period(tariffName: "Xcel TOU", periodName: "OFF_PEAK", netGridKwh: -2.0, cost: -0.08)]
        )
        let sellTiming = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(from: timeline, bill: sellBill, at: now)
        )
        #expect(sellTiming == ActiveLoadTiming(
            periodName: "OFF_PEAK", buyRate: 0.11, sellRate: 0.04,
            marginalCost: 0.04, basis: "sell", balanceKwh: 2.0, energyDataThrough: through
        ))

        let buyBill = Self.makeBill(
            cycleStart: cycleStart, cycleEnd: cycleEnd, through: through,
            periods: [Period(tariffName: "Xcel TOU", periodName: "OFF_PEAK", netGridKwh: 3.0, cost: 0.33)]
        )
        let buyTiming = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(from: timeline, bill: buyBill, at: now)
        )
        #expect(buyTiming.basis == "buy")
        #expect(buyTiming.marginalCost == 0.11)
        #expect(buyTiming.balanceKwh == -3.0)

        let neutralBill = Self.makeBill(
            cycleStart: cycleStart, cycleEnd: cycleEnd, through: through,
            periods: [Period(tariffName: "Xcel TOU", periodName: "OFF_PEAK", netGridKwh: -0.05, cost: -0.002)]
        )
        let neutralTiming = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(from: timeline, bill: neutralBill, at: now)
        )
        #expect(neutralTiming.basis == "neutral")
        #expect(neutralTiming.marginalCost == 0.11)
        #expect(abs((neutralTiming.balanceKwh ?? 0) - 0.05) < 1e-9)
    }

    @Test("Marks an unobserved active period even when another period has cycle data")
    func marksUnobservedActivePeriod() throws {
        let cycleStart = try Self.denverTime(2026, 6, 1)
        let cycleEnd = try Self.denverTime(2026, 7, 1)
        let now = try Self.denverTime(2026, 6, 10, hour: 12)
        let through = try Self.denverTime(2026, 6, 10, hour: 11, minute: 55)
        let unobservedBill = Self.makeBill(
            cycleStart: cycleStart,
            cycleEnd: cycleEnd,
            through: through,
            periods: [Period(tariffName: "Xcel TOU", periodName: "ON_PEAK", netGridKwh: 5.0, cost: 1.6)]
        )
        let timing = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(from: Self.makeTimeline(), bill: unobservedBill, at: now)
        )
        #expect(timing.basis == "unobserved")
        #expect(timing.balanceKwh == nil)
        #expect(timing.marginalCost == 0.11)
        #expect(timing.energyDataThrough == through)
    }

    @Test("Adds only delta samples newer than bill.sources.energyDataThrough without double-counting")
    func addsIncrementalTodayDeltaWithoutDoubleCounting() throws {
        let cycleStart = try Self.denverTime(2026, 6, 1)
        let cycleEnd = try Self.denverTime(2026, 7, 1)
        let dayStart = try Self.denverTime(2026, 6, 10)
        // Bill already includes slots through 11:55 (slot 143): OFF_PEAK netGridKwh = -2.0 (+2.0 kWh banked).
        let billThrough = dayStart.addingTimeInterval(143 * 300)
        let bill = Self.makeBill(
            cycleStart: cycleStart,
            cycleEnd: cycleEnd,
            through: billThrough,
            periods: [Period(tariffName: "Xcel TOU", periodName: "OFF_PEAK", netGridKwh: -2.0, cost: -0.08)]
        )

        var gridWh = [Double?](repeating: nil, count: 288)
        // Slot 142 (11:50) & Slot 143 (11:55): already counted by bill! Must NOT be added again.
        gridWh[142] = -5_000
        gridWh[143] = -5_000
        // Slot 144 (12:00) & Slot 145 (12:05): newer OFF_PEAK imports (+1.5 kWh + +1.0 kWh = +2.5 kWh import).
        gridWh[144] = 1_500
        gridWh[145] = 1_000
        // Slot 192 (16:00): newer ON_PEAK import (+4.0 kWh) -> different period, must not affect OFF_PEAK.
        gridWh[192] = 4_000

        let today = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [Double?](repeating: nil, count: 288),
            gridWh: gridWh
        )

        let offPeakNow = try Self.denverTime(2026, 6, 10, hour: 12, minute: 10)
        let offPeakResult = ActiveLoadTimingProjection.evaluate(
            from: Self.makeTimeline(),
            bill: bill,
            today: today,
            at: offPeakNow
        )
        #expect(offPeakResult.activeTariff == "Summer - Xcel TOU")
        let offPeak = try #require(offPeakResult.activeLoadTiming)
        // +2.0 kWh (bill) - 2.5 kWh (slots 144..145) = -0.5 kWh -> buy
        #expect(offPeak.basis == "buy")
        #expect(abs((offPeak.balanceKwh ?? 0) - -0.5) < 1e-9)
        #expect(offPeak.energyDataThrough == dayStart.addingTimeInterval(192 * 300))

        // At 16:05 (ON_PEAK), slot 192's 4.0 kWh import makes ON_PEAK observed (-4.0 kWh -> buy).
        let onPeakNow = try Self.denverTime(2026, 6, 10, hour: 16, minute: 5)
        let onPeak = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(
                from: Self.makeTimeline(),
                bill: bill,
                today: today,
                at: onPeakNow
            )
        )
        #expect(onPeak.periodName == "ON_PEAK")
        #expect(onPeak.basis == "buy")
        #expect(abs((onPeak.balanceKwh ?? 0) - -4.0) < 1e-9)
    }

    @Test("Ignores an expired bill from a previous billing cycle")
    func ignoresExpiredBill() throws {
        let oldStart = try Self.denverTime(2026, 5, 1)
        let oldEnd = try Self.denverTime(2026, 6, 1)
        let oldBill = Self.makeBill(
            cycleStart: oldStart,
            cycleEnd: oldEnd,
            through: oldEnd.addingTimeInterval(-300),
            periods: [Period(tariffName: "Xcel TOU", periodName: "OFF_PEAK", netGridKwh: -50.0, cost: -2.0)]
        )
        let dayStart = try Self.denverTime(2026, 6, 10)
        let today = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [100],
            gridWh: [1_000]
        )
        let now = try Self.denverTime(2026, 6, 10, hour: 12)
        let timing = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(
                from: Self.makeTimeline(),
                bill: oldBill,
                today: today,
                billingDay: 1,
                at: now
            )
        )
        // Old 50 kWh bank must NOT carry over into June's cycle.
        #expect(timing.basis == "buy")
        #expect(abs((timing.balanceKwh ?? 0) - -1.0) < 1e-9)
        #expect(timing.energyDataThrough == dayStart)
    }

    @Test("Matches golden server fixture loadTiming active period")
    func matchesGoldenFixture() throws {
        let fixture = try BillPricingFixture.load("single-plan-cycle")
        let expectedTiming = try #require(fixture.expected.loadTiming)
        let activeCandidate = expectedTiming.periods.first(where: \.isActive)
        let expectedActive = try #require(activeCandidate)
        let bill = Self.makeBill(
            cycleStart: fixture.expected.currentBill.cycleStart,
            cycleEnd: fixture.expected.currentBill.cycleEnd,
            through: fixture.expected.outlook?.observedThrough,
            periods: fixture.expected.currentBill.periods.map {
                Period(tariffName: $0.tariffName, periodName: $0.periodName, netGridKwh: $0.netGridKwh, cost: $0.cost)
            }
        )
        let projected = try #require(
            ActiveLoadTimingProjection.activeLoadTiming(from: fixture.timeline, bill: bill, at: fixture.now)
        )
        #expect(projected.periodName == expectedActive.name)
        #expect(projected.basis == expectedActive.basis)
        #expect(projected.buyRate == expectedActive.buyRate)
        #expect(projected.sellRate == expectedActive.sellRate)
        #expect(projected.marginalCost == expectedActive.marginalCost)
        #expect(abs((projected.balanceKwh ?? 0) - expectedActive.cycleNetExportKwh) < 1e-6)
    }
}
