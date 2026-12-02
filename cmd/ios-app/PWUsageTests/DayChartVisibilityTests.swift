import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Day chart visibility")
struct DayChartVisibilityTests {
    @Test func startsWithEverySeriesShown() {
        let visibility = DayChartVisibility()
        #expect(visibility.visible == Set(DayChartSeries.allCases))
        #expect(DayChartSeries.allCases.allSatisfy(visibility.isVisible))
    }

    @Test func tapTogglesOneSeriesOffAndBackOn() {
        var visibility = DayChartVisibility()
        visibility.toggle(.grid)
        #expect(visibility.visible == [.solar, .usage, .battery])
        #expect(!visibility.isVisible(.grid))
        visibility.toggle(.grid)
        #expect(visibility.visible == Set(DayChartSeries.allCases))
    }

    @Test func everySeriesCanBeToggledOff() {
        var visibility = DayChartVisibility()
        DayChartSeries.allCases.forEach { visibility.toggle($0) }
        #expect(visibility.visible.isEmpty)
    }

    @Test func holdingShowsOnlyTheHeldSeriesAndKeepsItAfterRelease() {
        var visibility = DayChartVisibility()
        visibility.toggle(.grid)
        visibility.hold(.battery)
        #expect(visibility.visible == [.battery])
        visibility.release(.battery)
        #expect(visibility.visible == [.battery])
    }

    @Test func holdingSeveralAtOnceKeepsThemAllAfterTheLastRelease() {
        var visibility = DayChartVisibility()
        visibility.hold(.solar)
        visibility.hold(.grid)
        #expect(visibility.visible == [.solar, .grid])
        visibility.release(.solar)
        #expect(visibility.visible == [.solar, .grid])
        visibility.release(.grid)
        #expect(visibility.visible == [.solar, .grid])
    }

    @Test func aLaterHoldStartsAFreshSelection() {
        var visibility = DayChartVisibility()
        visibility.hold(.solar)
        visibility.release(.solar)
        visibility.hold(.grid)
        visibility.release(.grid)
        #expect(visibility.visible == [.grid])
    }

    @Test func holdingTheOnlyShownSeriesShowsEverything() {
        var visibility = DayChartVisibility()
        visibility.showOnly(.battery)
        visibility.hold(.battery)
        visibility.release(.battery)
        #expect(visibility.visible == Set(DayChartSeries.allCases))
    }

    @Test func holdingASeriesThatWasToggledOffShowsIt() {
        var visibility = DayChartVisibility()
        visibility.toggle(.usage)
        visibility.hold(.usage)
        visibility.release(.usage)
        #expect(visibility.visible == [.usage])
    }

    @Test func showOnlyKeepsJustThatSeries() {
        var visibility = DayChartVisibility()
        visibility.showOnly(.battery)
        #expect(visibility.visible == [.battery])
    }

    @Test func eachTileMapsToItsSeries() {
        #expect(DayChartSeries(TodayEnergyMetric.home) == .usage)
        #expect(DayChartSeries(TodayEnergyMetric.solar) == .solar)
        #expect(DayChartSeries(TodayEnergyMetric.grid) == .grid)
        #expect(DayChartSeries(TodayEnergyMetric.battery) == .battery)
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

    @Test func yDomainFitsOnlyTheDrawnSeries() {
        let model = model

        let all = DayChartVisibility.yDomain(of: model, series: DayChartSeries.allCases)
        #expect(abs(all.lowerBound - -4) < 0.001)
        #expect(abs(all.upperBound - 6.6) < 0.001)

        // The forecast scales with solar only.
        let battery = DayChartVisibility.yDomain(of: model, series: [.battery])
        #expect(battery.lowerBound == 0)
        #expect(abs(battery.upperBound - 2.2) < 0.001)

        // Never shorter than 1 kW, so a quiet line doesn't fill the plot.
        let none = DayChartVisibility.yDomain(of: model, series: [])
        #expect(none.lowerBound == 0)
        #expect(abs(none.upperBound - 1.1) < 0.001)
    }
}
