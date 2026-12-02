import Foundation
@testable import PWUsageCore
import Testing

@Suite("Today Cost Calculator")
struct TodayCostCalculatorTests {
    private static let denver = TimeZone(identifier: "America/Denver") ?? .gmt

    private static func makeDefaultPeriod() -> TariffPeriodDTO {
        let defaultWindows = [
            TimePeriodWindowInput(
                touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 16, toMinute: 0,
                buyRate: 0.11, sellRate: 0.04
            ),
            TimePeriodWindowInput(
                touName: .onPeak, fromHour: 16, fromMinute: 0, toHour: 21, toMinute: 0,
                buyRate: 0.32, sellRate: 0.05
            ),
            TimePeriodWindowInput(
                touName: .offPeak, fromHour: 21, fromMinute: 0, toHour: 24, toMinute: 0,
                buyRate: 0.11, sellRate: 0.04
            )
        ]
        let weekendWindows = [
            TimePeriodWindowInput(
                touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0,
                buyRate: 0.11, sellRate: 0.04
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
                    weekdayPeriods: defaultWindows,
                    weekendPeriods: weekendWindows
                )
            ]
        )
    }

    private static func makeTimeline(
        periods: [TariffPeriodDTO]? = nil,
        currency: String = "USD",
        timeZone: String = "America/Denver",
        holidayDates: [String] = []
    ) -> SiteTariffsTimelineResponse {
        SiteTariffsTimelineResponse(
            version: 2,
            siteId: "site-1",
            timezone: timeZone,
            currency: currency,
            periods: periods ?? [makeDefaultPeriod()],
            referencePeriods: [],
            battery: nil,
            reattribution: nil,
            holidayDates: holidayDates,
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

    private static func denverMidnight(_ year: Int, _ month: Int, _ day: Int) throws -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = denver
        return try #require(
            calendar.date(from: DateComponents(year: year, month: month, day: day))
        )
    }

    @Test("Prices an all-import day")
    func pricesAllImportDay() throws {
        // Wednesday 2026-06-10: slots 0..11 (OFF_PEAK, 2 kWh) and slots 192..203 (ON_PEAK, 3 kWh).
        let dayStart = try Self.denverMidnight(2026, 6, 10)
        var gridWh = [Double?](repeating: nil, count: 288)
        for slot in 0 ..< 12 { gridWh[slot] = 2_000.0 / 12.0 }
        for slot in 192 ..< 204 { gridWh[slot] = 3_000.0 / 12.0 }

        let day = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [Double?](repeating: nil, count: 288),
            gridWh: gridWh
        )
        let cost = try #require(TodayCostCalculator.cost(
            day: day,
            timeline: Self.makeTimeline(),
            currency: "USD",
            timeZone: Self.denver
        ))

        let expected = 2.0 * 0.11 + 3.0 * 0.32
        #expect(abs(cost.importCharges - expected) < 1e-9)
        #expect(cost.exportCredits == 0)
        #expect(abs(cost.netCost - expected) < 1e-9)
        #expect(cost.currency == "USD")
    }

    @Test("Prices an all-export day")
    func pricesAllExportDay() throws {
        let dayStart = try Self.denverMidnight(2026, 6, 10)
        var gridWh = [Double?](repeating: nil, count: 288)
        for slot in 120 ..< 132 { gridWh[slot] = -5_000.0 / 12.0 } // 5 kWh export in OFF_PEAK

        let day = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [Double?](repeating: nil, count: 288),
            gridWh: gridWh
        )
        let cost = try #require(TodayCostCalculator.cost(
            day: day,
            timeline: Self.makeTimeline(currency: "EUR"),
            currency: "EUR",
            timeZone: Self.denver
        ))

        #expect(cost.importCharges == 0)
        #expect(abs(cost.exportCredits - 0.20) < 1e-9)
        #expect(abs(cost.netCost - -0.20) < 1e-9)
        #expect(cost.currency == "EUR")
    }

    @Test("Nets within each TOU period and splits importCharges and exportCredits separately")
    func netsWithinPeriodsAndSplitsChargesFromCredits() throws {
        // Wednesday 2026-06-10:
        // OFF_PEAK: 1 kWh import + 3 kWh export -> nets -2 kWh export -> credit 2 * 0.04 = 0.08
        // ON_PEAK:  4 kWh import + 1 kWh export -> nets +3 kWh import -> charge 3 * 0.32 = 0.96
        let dayStart = try Self.denverMidnight(2026, 6, 10)
        var gridWh = [Double?](repeating: nil, count: 288)
        gridWh[0] = 1_000 // OFF_PEAK import
        gridWh[1] = -3_000 // OFF_PEAK export
        gridWh[192] = 4_000 // ON_PEAK import
        gridWh[193] = -1_000 // ON_PEAK export

        let day = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [Double?](repeating: nil, count: 288),
            gridWh: gridWh
        )
        let cost = try #require(TodayCostCalculator.cost(
            day: day,
            timeline: Self.makeTimeline(),
            currency: "USD",
            timeZone: Self.denver
        ))

        #expect(abs(cost.importCharges - 0.96) < 1e-9)
        #expect(abs(cost.exportCredits - 0.08) < 1e-9)
        #expect(abs(cost.netCost - 0.88) < 1e-9)
    }

    @Test("Applies holiday weekend schedule during mid-day peak hours")
    func usesHolidayWeekendRates() throws {
        // Wednesday 2026-06-10 marked as a holiday -> uses weekend OFF_PEAK all day even at 16:00.
        let dayStart = try Self.denverMidnight(2026, 6, 10)
        var gridWh = [Double?](repeating: nil, count: 288)
        gridWh[192] = 2_000

        let day = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [Double?](repeating: nil, count: 288),
            gridWh: gridWh
        )
        let cost = try #require(TodayCostCalculator.cost(
            day: day,
            timeline: Self.makeTimeline(holidayDates: ["2026-06-10"]),
            currency: "USD",
            timeZone: Self.denver
        ))
        #expect(abs(cost.netCost - 2.0 * 0.11) < 1e-9)
    }

    @Test("Returns zero cost for a zero-grid day and nil when empty")
    func handlesZeroGridAndEmptyDays() throws {
        let dayStart = try Self.denverMidnight(2026, 6, 10)
        let zeroDay = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [100],
            gridWh: [0]
        )
        let zeroCost = try #require(TodayCostCalculator.cost(
            day: zeroDay,
            timeline: Self.makeTimeline(),
            currency: "USD",
            timeZone: Self.denver
        ))
        #expect(zeroCost == TodayEnergyCost(netCost: 0, importCharges: 0, exportCredits: 0, currency: "USD"))

        let emptyDay = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .empty,
            fetchedAt: nil,
            solarWh: [nil, nil],
            gridWh: [nil, nil]
        )
        #expect(TodayCostCalculator.cost(
            day: emptyDay,
            timeline: Self.makeTimeline(),
            currency: "USD",
            timeZone: Self.denver
        ) == nil)
    }

    @Test("Returns nil when tariff timeline is empty or leaves a slot uncovered")
    func returnsNilForMissingOrUncoveredTariff() throws {
        let dayStart = try Self.denverMidnight(2026, 6, 10)
        let day = SiteDayRecord(
            day: "2026-06-10",
            dayStart: dayStart,
            status: .open,
            fetchedAt: nil,
            solarWh: [100],
            gridWh: [500]
        )

        #expect(TodayCostCalculator.cost(
            day: day,
            timeline: Self.makeTimeline(periods: []),
            currency: "USD",
            timeZone: Self.denver
        ) == nil)

        let partialPeriod = TariffPeriodDTO(
            periodId: 2,
            tariffId: 102,
            name: "Partial",
            version: 1,
            source: .manual,
            effectiveFrom: "2026-01-01",
            effectiveTo: nil,
            isCurrentToday: true,
            updatedBy: nil,
            seasons: [
                TariffSeasonInput(
                    name: "All",
                    fromMonth: 1,
                    toMonth: 12,
                    weekdayPeriods: [
                        TimePeriodWindowInput(
                            touName: .onPeak, fromHour: 12, fromMinute: 0, toHour: 24, toMinute: 0,
                            buyRate: 0.30, sellRate: 0.05
                        )
                    ],
                    weekendPeriods: []
                )
            ]
        )
        #expect(TodayCostCalculator.cost(
            day: day,
            timeline: Self.makeTimeline(periods: [partialPeriod]),
            currency: "USD",
            timeZone: Self.denver
        ) == nil)
    }

    @Test("Matches golden server fixture day cost for single-plan-cycle, holiday, and DST days")
    func matchesGoldenFixtures() throws {
        for name in ["single-plan-cycle", "dst-spring-forward", "dst-fall-back", "holiday-weekday"] {
            let fixture = try BillPricingFixture.load(name)
            let firstDay = try #require(fixture.days.first)
            let zone = try #require(TimeZone(identifier: fixture.timeline.timezone))
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = zone
            let nextMidnight = try #require(calendar.date(byAdding: .day, value: 1, to: firstDay.dayStart))
            let expectedPoint = fixture.expected.outlook?.points.first { $0.date == nextMidnight }
            let expectedEndPoint = try #require(expectedPoint)

            let record = SiteDayRecord(
                day: firstDay.day,
                dayStart: firstDay.dayStart,
                status: .complete,
                final: true,
                fetchedAt: nil,
                solarWh: firstDay.solarWh.map { $0.map(Double.init) },
                loadWh: firstDay.loadWh.map { $0.map(Double.init) },
                gridWh: firstDay.gridWh.map { $0.map(Double.init) }
            )
            let cost = try #require(TodayCostCalculator.cost(
                day: record,
                timeline: fixture.timeline,
                currency: fixture.timeline.currency,
                timeZone: zone
            ))
            #expect(abs(cost.netCost - expectedEndPoint.estimatedCost) < 1e-6, "\(name)")
        }
    }

    @Test("Uses exact dailyPeriods for plans with Sunday vs Saturday rate exceptions")
    func usesDailyPeriodsForDaySpecificSchedules() throws {
        // 2026-06-14 is a Sunday; Saturday is 10c/kWh and Sunday is 50c/kWh.
        let sat = [TimePeriodWindowInput(
            touName: .offPeak, periodKey: "Off-Peak", fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0,
            buyRate: 0.10, sellRate: 0.03
        )]
        let sun = [TimePeriodWindowInput(
            touName: .onPeak, periodKey: "Peak", fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0,
            buyRate: 0.50, sellRate: 0.03
        )]
        let period = TariffPeriodDTO(
            periodId: 3, tariffId: 103, name: "Day-Specific Plan", version: 1, source: .tesla,
            effectiveFrom: "2026-01-01", effectiveTo: nil, isCurrentToday: true, updatedBy: nil,
            seasons: [TariffSeasonInput(
                name: "All Year", fromMonth: 1, toMonth: 12, weekdayPeriods: sat, weekendPeriods: sat,
                dailyPeriods: [sun, sat, sat, sat, sat, sat, sat]
            )]
        )
        let sundayStart = try Self.denverMidnight(2026, 6, 14)
        var gridWh = [Double?](repeating: nil, count: 288)
        gridWh[120] = 1_000
        let sunday = SiteDayRecord(
            day: "2026-06-14", dayStart: sundayStart, status: .open, fetchedAt: nil,
            solarWh: [Double?](repeating: nil, count: 288), gridWh: gridWh
        )
        let cost = try #require(TodayCostCalculator.cost(
            day: sunday, timeline: Self.makeTimeline(periods: [period]), currency: "USD", timeZone: Self.denver
        ))
        #expect(abs(cost.netCost - 0.50) < 1e-9)
        #expect(abs(cost.importCharges - 0.50) < 1e-9)

        // Observed holiday on a weekday uses Saturday's schedule (10c), matching server Schedule.
        let holidayCost = try #require(TodayCostCalculator.cost(
            day: sunday,
            timeline: Self.makeTimeline(periods: [period], holidayDates: ["2026-06-14"]),
            currency: "USD",
            timeZone: Self.denver
        ))
        #expect(abs(holidayCost.netCost - 0.10) < 1e-9)
    }
}
