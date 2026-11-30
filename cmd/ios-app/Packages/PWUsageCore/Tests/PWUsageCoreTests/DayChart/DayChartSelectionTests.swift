import Foundation
@testable import PWUsageCore
import Testing

@Suite("Day chart selection")
struct DayChartSelectionTests {
    private static let zone = TimeZone(identifier: "America/Los_Angeles") ?? .gmt
    private static let dayStart: Date = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: DateComponents(year: 2026, month: 11, day: 10)) ?? .distantPast
    }()

    private static func at(_ hour: Int, _ minute: Int = 0) -> Date {
        dayStart.addingTimeInterval(Double(hour * 3600 + minute * 60))
    }

    /// Readings from midnight through 10:00, now at 10:00, and a forecast of 1 kW from 9:00 to 12:00
    /// then 3 kW from 12:00 to 15:00.
    private static func model() -> DayChartModel {
        let slots = 10 * 12 + 1
        let day = EnergyFlowDay(
            day: "2026-11-10", dayStart: dayStart,
            solarWh: Array(repeating: 100, count: slots), loadWh: Array(repeating: 50, count: slots),
            gridWh: [], batteryWh: [], batterySoc: []
        )
        return DayChartModel(
            day: day,
            forecast: [
                SolarForecastInterval(periodStart: at(9), periodEnd: at(12), powerKw: 1),
                SolarForecastInterval(periodStart: at(12), periodEnd: at(15), powerKw: 3)
            ],
            now: at(10), timeZone: zone
        )
    }

    @Test("Past the last reading, the selection carries the forecast alone")
    func forecastPastReadings() {
        let selection = Self.model().selection(at: Self.at(13, 2))
        #expect(selection.time == Self.at(13))
        #expect(selection.point == nil)
        #expect(selection.forecastKw == 3)
    }

    @Test("Over readings, the selection carries the reading and the forecast for that time")
    func readingAndForecast() {
        let selection = Self.model().selection(at: Self.at(9, 31))
        #expect(selection.time == Self.at(9, 30))
        #expect(selection.point?.solarKw == 1.2)
        #expect(selection.forecastKw == 1)
    }

    @Test("Without a forecast interval there, the forecast is nil")
    func noForecastBeforeIt() {
        let selection = Self.model().selection(at: Self.at(6))
        #expect(selection.point != nil)
        #expect(selection.forecastKw == nil)
    }

    @Test("A drag beyond the axis clamps to its ends")
    func clampsToAxis() {
        let model = Self.model()
        #expect(model.selection(at: Self.at(20)).time == model.axisEnd)
        #expect(model.selection(at: Self.dayStart.addingTimeInterval(-600)).time == Self.dayStart)
    }
}
