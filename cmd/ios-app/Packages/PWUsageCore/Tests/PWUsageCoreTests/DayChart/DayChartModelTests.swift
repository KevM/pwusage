import Foundation
@testable import PWUsageCore
import Testing

@Suite("Day chart model")
struct DayChartModelTests {
    private static let zone = TimeZone(identifier: "America/Los_Angeles") ?? .gmt

    private static func calendar() -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }

    private static func localMidnight(_ year: Int, _ month: Int, _ day: Int) -> Date {
        calendar().date(from: DateComponents(year: year, month: month, day: day)) ?? .distantPast
    }

    private static func localTime(_ dayStart: Date, hour: Int, minute: Int = 0, second: Int = 0) -> Date {
        dayStart.addingTimeInterval(Double(hour * 3600 + minute * 60 + second))
    }

    private static func flowDay(
        dayStart: Date,
        solar: [Float?] = [],
        load: [Float?] = [],
        grid: [Float?] = [],
        battery: [Float?] = []
    ) -> EnergyFlowDay {
        let count = max(solar.count, load.count, grid.count, battery.count)
        func padded(_ series: [Float?]) -> [Float?] {
            series + Array(repeating: nil, count: count - series.count)
        }
        return EnergyFlowDay(
            day: "2026-11-10",
            dayStart: dayStart,
            solarWh: padded(solar),
            loadWh: padded(load),
            gridWh: padded(grid),
            batteryWh: padded(battery),
            batterySoc: Array(repeating: nil, count: count)
        )
    }

    private static func interval(from start: Date, to end: Date, kw powerKw: Double) -> SolarForecastInterval {
        SolarForecastInterval(periodStart: start, periodEnd: end, powerKw: powerKw)
    }

    @Test("Converts Wh per slot to kW")
    func convertsWhPerSlotToKw() throws {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        let first = try #require(model.points.first)
        #expect(first.solarKw == 3.0)
    }

    @Test("Solar covered is the smaller of solar and load")
    func solarCoveredIsMinOfSolarAndLoad() throws {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250, nil], load: [166.6667, 100]),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        let covered = try #require(model.points.first?.solarCoveredKw)
        #expect(abs(covered - 2) < 0.001)
        #expect(model.points[1].solarCoveredKw == nil)
    }

    @Test("Solar covered is nil when solar is nil")
    func solarCoveredNilWithoutSolar() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [nil, 250], load: [500, 500]),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.points[0].solarCoveredKw == nil)
        #expect(model.points[1].solarCoveredKw == 3.0)
    }

    @Test("A nil load slot stays nil")
    func gapsStayNil() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250, 250], load: [nil, 500]),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.points[0].loadKw == nil)
        #expect(model.points[1].loadKw == 6.0)
    }

    @Test("A spring-forward day has 276 slots, 300 seconds apart")
    func dstDayHas276Slots() throws {
        let dayStart = Self.localMidnight(2026, 3, 8)
        let slots = 276
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: Array(repeating: 100, count: slots)),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.points.count == slots)
        for (index, pair) in zip(model.points, model.points.dropFirst()).enumerated() {
            let gap = pair.1.time.timeIntervalSince(pair.0.time)
            #expect(gap == 300, "gap after slot \(index) was \(gap)")
        }
        let last = try #require(model.points.last)
        #expect(last.time <= dayStart.addingTimeInterval(Double(slots) * 300))
    }

    @Test("A fall-back day has 300 slots, 300 seconds apart")
    func dstDayHas300Slots() throws {
        let dayStart = Self.localMidnight(2026, 11, 1)
        let slots = 300
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: Array(repeating: 100, count: slots)),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.points.count == slots)
        for (index, pair) in zip(model.points, model.points.dropFirst()).enumerated() {
            let gap = pair.1.time.timeIntervalSince(pair.0.time)
            #expect(gap == 300, "gap after slot \(index) was \(gap)")
        }
        let last = try #require(model.points.last)
        #expect(last.time <= dayStart.addingTimeInterval(Double(slots) * 300))
    }

    @Test("Forecast is empty and now is nil when the day is not today")
    func forecastOnlyForToday() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let intervals = [
            Self.interval(from: Self.localTime(dayStart, hour: 9), to: Self.localTime(dayStart, hour: 10), kw: 2)
        ]
        let nextDay = Self.localTime(dayStart, hour: 36)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: intervals,
            now: nextDay,
            timeZone: Self.zone
        )
        #expect(model.forecast.isEmpty)
        #expect(model.now == nil)
    }

    @Test("Forecast and now are set for today")
    func forecastForToday() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let now = Self.localTime(dayStart, hour: 11)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: [
                Self.interval(
                    from: Self.localTime(dayStart, hour: 9), to: Self.localTime(dayStart, hour: 9, minute: 5), kw: 2
                )
            ],
            now: now,
            timeZone: Self.zone
        )
        #expect(model.forecast == [DayChartForecastPoint(time: Self.localTime(dayStart, hour: 9), powerKw: 2)])
        #expect(model.now == now)
    }

    @Test("Axis ends at the last positive forecast or now")
    func axisEndsAtLastPositiveForecastOrNow() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let now = Self.localTime(dayStart, hour: 11)
        let forecast = [
            Self.interval(
                from: Self.localTime(dayStart, hour: 6), to: Self.localTime(dayStart, hour: 16, minute: 45), kw: 1
            ),
            Self.interval(
                from: Self.localTime(dayStart, hour: 16, minute: 45), to: Self.localTime(dayStart, hour: 17), kw: 0
            )
        ]
        let withForecast = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: forecast,
            now: now,
            timeZone: Self.zone
        )
        #expect(withForecast.axisEnd == Self.localTime(dayStart, hour: 16, minute: 45))

        let withoutForecast = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: [],
            now: now,
            timeZone: Self.zone
        )
        #expect(withoutForecast.axisEnd == now)
    }

    @Test("A forecast interval that does not overlap the day is dropped")
    func forecastOutsideTheDayIsDropped() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: [
                Self.interval(
                    from: Self.localTime(dayStart, hour: -3), to: Self.localTime(dayStart, hour: 0), kw: 1
                ),
                Self.interval(
                    from: Self.localTime(dayStart, hour: 24), to: Self.localTime(dayStart, hour: 25), kw: 1
                )
            ],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.forecast.isEmpty)
    }

    @Test("A forecast interval starting before midnight is clipped to the day start")
    func forecastBeforeMidnightIsClipped() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: [
                Self.interval(
                    from: Self.localTime(dayStart, hour: -1), to: Self.localTime(dayStart, hour: 1), kw: 1.5
                )
            ],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.forecast == [DayChartForecastPoint(time: dayStart, powerKw: 1.5)])
    }

    @Test("Today's axis is capped at midnight when the forecast runs past it")
    func axisEndIsCappedAtMidnight() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: [
                Self.interval(
                    from: Self.localTime(dayStart, hour: 22), to: Self.localTime(dayStart, hour: 27), kw: 1
                )
            ],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.axisEnd == Self.localMidnight(2026, 11, 11))
    }

    @Test("No forecast point lies after the axis end")
    func noForecastPointAfterAxisEnd() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: [
                Self.interval(
                    from: Self.localTime(dayStart, hour: 9), to: Self.localTime(dayStart, hour: 16), kw: 2
                ),
                Self.interval(
                    from: Self.localTime(dayStart, hour: 17), to: Self.localTime(dayStart, hour: 20), kw: 0
                )
            ],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.axisEnd == Self.localTime(dayStart, hour: 16))
        #expect(model.forecast == [DayChartForecastPoint(time: Self.localTime(dayStart, hour: 9), powerKw: 2)])
        #expect(model.forecast.allSatisfy { $0.time <= model.axisEnd })
    }

    @Test("A past day's axis ends at the next site-local midnight")
    func pastDayAxisEndsAtMidnight() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [250]),
            forecast: [],
            now: Self.localTime(dayStart, hour: 36),
            timeZone: Self.zone
        )
        #expect(model.axisEnd == Self.localMidnight(2026, 11, 11))
    }

    @Test("Y domain covers negatives and the forecast peak with 10% headroom")
    func yDomainIncludesNegativesAndForecastPeak() throws {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let now = Self.localTime(dayStart, hour: 11)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, grid: [-166.6667]),
            forecast: [
                Self.interval(
                    from: Self.localTime(dayStart, hour: 10), to: Self.localTime(dayStart, hour: 10, minute: 5), kw: 5.4
                )
            ],
            now: now,
            timeZone: Self.zone
        )
        #expect(abs(model.yDomain.lowerBound + 2) < 1e-3)
        #expect(abs(model.yDomain.upperBound - 5.94) < 1e-9)
    }

    @Test("An all-nil day has no readings")
    func noReadingsMeansHasReadingsFalse() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, solar: [nil, nil], load: [nil, nil]),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.hasReadings == false)
        #expect(model.points.isEmpty)
    }

    @Test("Totals come from DayEnergyTotals")
    func totalsMatchDayEnergyTotals() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let day = Self.flowDay(dayStart: dayStart, solar: [250, 250], load: [100, 100])
        let model = DayChartModel(day: day, forecast: [], now: Self.localTime(dayStart, hour: 11), timeZone: Self.zone)
        #expect(model.totals == DayEnergyTotals.sum(day))
    }

    @Test("Nearest point snaps to the 5-minute slot, ties going later")
    func pointNearestSnapsToSlot() throws {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, load: Array(repeating: 500, count: 130)),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        let twoForty = Self.localTime(dayStart, hour: 10, minute: 2, second: 40)
        let tenOhTwoForty = try #require(model.point(nearest: twoForty))
        #expect(tenOhTwoForty.time == Self.localTime(dayStart, hour: 10, minute: 5))
        let tenOhTwo = try #require(model.point(nearest: Self.localTime(dayStart, hour: 10, minute: 2)))
        #expect(tenOhTwo.time == Self.localTime(dayStart, hour: 10))
        let tie = try #require(model.point(nearest: Self.localTime(dayStart, hour: 10, minute: 2, second: 30)))
        #expect(tie.time == Self.localTime(dayStart, hour: 10, minute: 5))
    }

    @Test("Nearest point is nil outside the points")
    func pointNearestNilOutsidePoints() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart, load: [500, 500]),
            forecast: [],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.point(nearest: Self.localTime(dayStart, hour: 12)) == nil)
        #expect(model.point(nearest: dayStart.addingTimeInterval(-3600)) == nil)
    }
}
