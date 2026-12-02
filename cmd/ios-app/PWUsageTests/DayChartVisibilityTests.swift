import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Day chart visibility")
struct DayChartVisibilityTests {
    @Test func startsWithEverythingShown() {
        let visibility = DayChartVisibility()
        #expect(visibility.visible == Set(DayChartSeries.allCases))
        #expect(visibility.showsForecast)
        #expect(!visibility.isFiltered)
    }

    @Test func toggleHidesASeriesAndShowsItAgain() {
        var visibility = DayChartVisibility()
        visibility.toggle(.grid)
        #expect(visibility.visible == [.solar, .usage, .battery])
        #expect(!visibility.isVisible(.grid))
        #expect(visibility.isFiltered)
        visibility.toggle(.grid)
        #expect(visibility.visible == Set(DayChartSeries.allCases))
        #expect(!visibility.isFiltered)
    }

    @Test func hidingTheForecastCountsAsFiltered() {
        var visibility = DayChartVisibility()
        visibility.showsForecast = false
        #expect(visibility.isFiltered)
    }

    @Test func showAllUndoesEveryFilter() {
        var visibility = DayChartVisibility()
        DayChartSeries.allCases.forEach { visibility.toggle($0) }
        visibility.showsForecast = false
        #expect(visibility.visible.isEmpty)
        visibility.showAll()
        #expect(visibility == DayChartVisibility())
    }

    /// One 5-minute slot of solar 5, load 1, grid −4 (export) and battery 2 kW, with a 6 kW forecast.
    private var model: DayChartModel {
        let timeZone = TimeZone(identifier: "America/Chicago") ?? .gmt
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let dayStart = calendar.date(from: DateComponents(year: 2027, month: 1, day: 15)) ?? .now
        func slot(_ kilowatts: Double) -> [Float?] { [Float(kilowatts * 1000 / 12)] }
        let day = EnergyFlowDay(
            day: "2027-01-15", dayStart: dayStart, solarWh: slot(5), loadWh: slot(1),
            gridWh: slot(-4), batteryWh: slot(2), batterySoc: []
        )
        let forecast = [SolarForecastInterval(
            periodStart: dayStart, periodEnd: dayStart.addingTimeInterval(1800), powerKw: 6
        )]
        return DayChartModel(day: day, forecast: forecast, now: dayStart.addingTimeInterval(3600), timeZone: timeZone)
    }

    @Test func yDomainFitsOnlyWhatIsDrawn() {
        let model = model

        let all = DayChartVisibility.yDomain(of: model, series: DayChartSeries.allCases, showsForecast: true)
        #expect(abs(all.lowerBound - -4) < 0.001)
        #expect(abs(all.upperBound - 6.6) < 0.001)

        let noForecast = DayChartVisibility.yDomain(of: model, series: [.solar], showsForecast: false)
        #expect(noForecast.lowerBound == 0)
        #expect(abs(noForecast.upperBound - 5.5) < 0.001)

        let battery = DayChartVisibility.yDomain(of: model, series: [.battery], showsForecast: false)
        #expect(abs(battery.upperBound - 2.2) < 0.001)

        // Never shorter than 1 kW, so a quiet line doesn't fill the plot.
        let none = DayChartVisibility.yDomain(of: model, series: [], showsForecast: false)
        #expect(none.lowerBound == 0)
        #expect(abs(none.upperBound - 1.1) < 0.001)
    }
}
