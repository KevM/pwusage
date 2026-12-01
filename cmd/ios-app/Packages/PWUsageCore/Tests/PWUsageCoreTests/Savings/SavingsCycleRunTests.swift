import Foundation
@testable import PWUsageCore
import Testing

/// Pricing billing cycles in runs with a carried battery state must give exactly the all-days report.
@Suite("Savings cycle runs")
struct SavingsCycleRunTests {
    private static let battery = SiteBatteryDTO(
        nameplateEnergyWh: 13_500, nameplatePowerW: 5_000, backupReservePercent: 20
    )
    private static let slots = 24

    /// Deterministic pseudo-random history: hourly slots, battery flow from `batteryFrom`, a few days missing.
    private func history(from: String, through: String, batteryFrom: String) throws -> [EnergyFlowDay] {
        var seed: UInt64 = 0x9E37_79B9_7F4A_7C15
        func next() -> Float {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Float((seed >> 33) % 1000) / 10
        }
        let utc = try #require(TimeZone(identifier: "UTC"))
        var day = try #require(RatePlanCalendarDays.parseYMD(from, in: utc))
        let last = try #require(RatePlanCalendarDays.parseYMD(through, in: utc))
        var days: [EnergyFlowDay] = []
        var index = 0
        while day <= last {
            let ymd = RatePlanCalendarDays.formatYMD(day, in: utc)
            index += 1
            if index % 37 != 0 {
                let solar = (0 ..< Self.slots).map { hour in
                    Float?((6 ... 18).contains(hour) ? next() * 3 : 0)
                }
                let load = (0 ..< Self.slots).map { hour in
                    hour == 5 && index % 11 == 0 ? nil : Float?(next() * 2)
                }
                let grid = (0 ..< Self.slots).map { _ in Float?(next() - 50) }
                let battery = (0 ..< Self.slots).map { _ in Float?(ymd >= batteryFrom ? next() - 50 : 0) }
                try days.append(SavingsTestFixtures.makeDay(
                    ymd, solar: solar, load: load, grid: grid, battery: battery
                ))
            }
            day = day.addingTimeInterval(86400)
        }
        return days
    }

    private func timeline(battery: SiteBatteryDTO?) -> SiteTariffsTimelineResponse {
        let actual = [
            SavingsTestFixtures.makeFlatPeriod(
                id: 1, name: "Old", buyRate: 0.11, sellRate: 0.03,
                effectiveFrom: "2020-01-01", effectiveTo: "2024-06-30"
            ),
            SavingsTestFixtures.makeFlatPeriod(
                id: 3, name: "New", buyRate: 0.137, sellRate: 0.041, effectiveFrom: "2024-07-01"
            )
        ]
        let reference = [SavingsTestFixtures.makeFlatPeriod(
            id: 2, name: "Fixed", buyRate: 0.15, sellRate: 0.05, effectiveFrom: "2024-01-10"
        )]
        let base = SavingsTestFixtures.makeTimeline(actual: actual, reference: reference)
        return SiteTariffsTimelineResponse(
            version: base.version, siteId: base.siteId, timezone: base.timezone, currency: base.currency,
            periods: base.periods, referencePeriods: base.referencePeriods, battery: battery,
            reattribution: base.reattribution, holidayDates: base.holidayDates, teslaSync: base.teslaSync
        )
    }

    private func roundTrip<T: Codable>(_ value: T) throws -> T {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try decoder.decode(T.self, from: encoder.encode(value))
    }

    /// Prices `cycles` in runs of the given sizes, carrying the battery state, through JSON like the cache does.
    private func pricedInRuns(
        days: [EnergyFlowDay], cycles: [SavingsCycle], runSizes: [Int], override: String?, rates: SavingsRates
    ) throws -> (results: [SavingsCycleResult], carry: SavingsBatteryCarry) {
        var results: [SavingsCycleResult] = []
        var carry = SavingsBatteryCarry.initial
        var offset = 0
        var sizes = runSizes[...]
        while offset < cycles.count {
            let size = min(sizes.popFirst() ?? cycles.count, cycles.count - offset)
            let run = Array(cycles[offset ..< offset + size])
            let runDays = days.filter { $0.dayStart >= run[0].start && $0.dayStart < run[run.count - 1].end }
            let priced = try roundTrip(SavingsCalculator.priceRun(
                days: runDays, cycles: run, carry: carry,
                battery: SavingsBattery(battery: Self.battery, startOverride: override), rates: rates
            ))
            #expect(priced.count == run.count)
            results += priced.map(\.result)
            carry = try #require(priced.last).carry
            offset += size
        }
        return (results, carry)
    }

    @Test(arguments: [(15, nil as String?), (1, nil), (31, "2024-05-02")])
    func runsMatchTheAllDaysReport(billingDay: Int, override: String?) throws {
        let days = try history(from: "2023-11-20", through: "2026-02-10", batteryFrom: "2024-03-05")
        let timeline = timeline(battery: Self.battery)
        let actual = try #require(RatePeriodResolver(timeline: timeline))
        let reference = try #require(RatePeriodResolver(referenceOf: timeline))
        let now = try SavingsTestFixtures.makeUTCDate(year: 2026, month: 2, day: 10, hour: 15)
        let scenarios = SavingsScenarioFlows.build(days: days, battery: Self.battery, batteryStartOverride: override)
        let starts = ComponentStarts.make(
            solarDay: "2023-10-01", powerwallDay: override ?? scenarios.batteryStartDay, timeZone: actual.siteTimeZone
        )
        let expected = SavingsCalculator.compute(
            scenarios: scenarios, actual: actual, reference: reference, billingDay: billingDay, now: now, starts: starts
        )

        let firstStoredDay = try #require(days.first).dayStart
        let cycles = SavingsCalculator.cycles(
            billingDay: billingDay, firstDayStart: firstStoredDay, now: now, timeZone: actual.siteTimeZone
        )
        #expect(cycles.count > 24)
        for runSizes in [[1], [5, 1, 12], [cycles.count]] {
            let rates = SavingsRates(actual: actual, reference: reference, now: now)
            let priced = try pricedInRuns(
                days: days, cycles: cycles, runSizes: runSizes, override: override, rates: rates
            )
            #expect(priced.carry.startDay == scenarios.batteryStartDay)
            let report = SavingsCalculator.report(
                cycleResults: priced.results, rates: rates, billingDay: billingDay,
                firstStoredDay: firstStoredDay, batteryStartDay: priced.carry.startDay, starts: starts
            )
            #expect(report == expected)
        }
    }

    @Test func carryContinuesTheBatterySimulation() throws {
        let days = try history(from: "2024-01-01", through: "2024-03-31", batteryFrom: "2024-01-20")
        let whole = SavingsScenarioFlows.build(days: days, battery: Self.battery)
        let split = days.firstIndex { $0.day >= "2024-02-11" } ?? 0
        let head = SavingsScenarioFlows.build(
            days: Array(days[..<split]), battery: Self.battery, batteryStartOverride: nil, carry: .initial
        )
        let tail = SavingsScenarioFlows.build(
            days: Array(days[split...]), battery: Self.battery, batteryStartOverride: nil, carry: head.carry
        )
        #expect(head.carry.startDay == "2024-01-20")
        #expect(head.carry.stateWh != nil)
        #expect(head.scenarios.batteryFixed + tail.scenarios.batteryFixed == whole.batteryFixed)
        #expect(tail.scenarios.batteryStartDay == whole.batteryStartDay)
    }

    @Test func noBatteryCarriesTheStartWithoutAState() throws {
        let days = try history(from: "2024-01-01", through: "2024-01-31", batteryFrom: "2024-01-10")
        let built = SavingsScenarioFlows.build(days: days, battery: nil, batteryStartOverride: nil, carry: .initial)
        #expect(built.carry == SavingsBatteryCarry(startDay: "2024-01-10", stateWh: nil))
        #expect(built.scenarios.batteryFixed == SavingsScenarioFlows.build(days: days, battery: nil).batteryFixed)
    }

    @Test func dayStatusesSurviveTheCacheEncoding() throws {
        let days = try history(from: "2024-01-01", through: "2024-02-29", batteryFrom: "2030-01-01")
        let timeline = timeline(battery: nil)
        let actual = try #require(RatePeriodResolver(timeline: timeline))
        let reference = try #require(RatePeriodResolver(referenceOf: timeline))
        let now = try SavingsTestFixtures.makeUTCDate(year: 2024, month: 3, day: 1, hour: 0)
        let cycles = SavingsCalculator.cycles(
            billingDay: 1, firstDayStart: try #require(days.first).dayStart, now: now, timeZone: actual.siteTimeZone
        )
        let priced = SavingsCalculator.priceRun(
            days: days, cycles: cycles, carry: .initial, battery: SavingsBattery(battery: nil, startOverride: nil),
            rates: SavingsRates(actual: actual, reference: reference, now: now)
        )
        // January has days before the fixed plan starts (Jan 10), a missing day (Feb 6) and counted days.
        #expect(try roundTrip(priced) == priced)
        #expect(priced.prefix(2).allSatisfy { $0.result.dayStatusRuns.count > 1 })
    }
}
