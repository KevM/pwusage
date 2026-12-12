import Foundation
@testable import PWUsageCore
import Testing

@Suite("Day chart series filtering and battery SoC")
struct DayChartSocAndSeriesTests {
    private static let zone = TimeZone(identifier: "America/Los_Angeles") ?? .gmt

    private static func localMidnight(_ year: Int, _ month: Int, _ day: Int) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: DateComponents(year: year, month: month, day: day)) ?? .distantPast
    }

    private static func localTime(_ dayStart: Date, hour: Int, minute: Int = 0) -> Date {
        dayStart.addingTimeInterval(Double(hour * 3600 + minute * 60))
    }

    private static func flowDay(
        dayStart: Date,
        solar: [Float?] = [],
        load: [Float?] = [],
        grid: [Float?] = [],
        battery: [Float?] = [],
        soc: [Float?] = []
    ) -> EnergyFlowDay {
        let count = max(solar.count, load.count, grid.count, battery.count, soc.count)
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
            batterySoc: padded(soc)
        )
    }

    @Test("Y domain rescales to only visible series and optional forecast")
    func yDomainRescalesForVisibleSeries() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let now = Self.localTime(dayStart, hour: 12)
        // 500 Wh/slot = 6.0 kW solar; 100 Wh/slot = 1.2 kW load; -250 Wh/slot = -3.0 kW grid
        let day = Self.flowDay(dayStart: dayStart, solar: [500], load: [100], grid: [-250])
        let forecast = [SolarForecastInterval(
            periodStart: Self.localTime(dayStart, hour: 10),
            periodEnd: Self.localTime(dayStart, hour: 11),
            powerKw: 8.0
        )]
        let model = DayChartModel(day: day, forecast: forecast, now: now, timeZone: Self.zone)

        let loadOnly = model.yDomain(for: [.usage], includeForecast: false)
        #expect(loadOnly.lowerBound == 0)
        #expect(abs(loadOnly.upperBound - 1.32) < 1e-3)

        let loadWithForecast = model.yDomain(for: [.usage], includeForecast: true)
        #expect(abs(loadWithForecast.upperBound - 8.8) < 1e-3)

        let withGrid = model.yDomain(for: [.usage, .grid], includeForecast: false)
        #expect(abs(withGrid.lowerBound + 3.0) < 1e-3)

        let noneVisible = model.yDomain(for: [], includeForecast: false)
        #expect(noneVisible == 0 ... 1.1)
    }

    @Test("Battery SoC ignores out-of-range and non-finite values")
    func batterySocValidatesRange() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let day = Self.flowDay(
            dayStart: dayStart,
            load: [100, 100, 100, 100, 100],
            soc: [-5, 0, 64.5, 105, .nan]
        )
        let model = DayChartModel(
            day: day, forecast: [], now: Self.localTime(dayStart, hour: 12), timeZone: Self.zone
        )
        #expect(model.hasBatterySoc)
        #expect(model.points.map(\.batterySoc) == [nil, 0, 64.5, nil, nil])
    }

    @Test("SoC runs stay continuous across 15-minute gaps and split across multi-hour outages")
    func socRunsBridgeShortGapsAndSplitLongGaps() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        var load = [Float?](repeating: 100, count: 40)
        var soc = [Float?](repeating: nil, count: 40)
        // Slots 0, 3, 6 (15 minutes apart) -> one run
        soc[0] = 50
        soc[3] = 55
        soc[6] = 60
        // Slot 35 (2 hours 25 minutes after slot 6) -> second run
        soc[35] = 80
        load[39] = 100
        let day = Self.flowDay(dayStart: dayStart, load: load, soc: soc)
        let model = DayChartModel(
            day: day, forecast: [], now: Self.localTime(dayStart, hour: 12), timeZone: Self.zone
        )
        let runs = model.socRuns(maxGap: 7200)
        #expect(runs.count == 2)
        #expect(runs[0].map(\.percent) == [50, 55, 60])
        #expect(runs[1].map(\.percent) == [80])
    }

    @Test("Selection carries direct or nearby battery SoC within 15 minutes")
    func selectionResolvesBatterySoc() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let load = [Float?](repeating: 100, count: 12)
        var soc = [Float?](repeating: nil, count: 12)
        soc[2] = 74
        let day = Self.flowDay(dayStart: dayStart, load: load, soc: soc)
        let model = DayChartModel(
            day: day, forecast: [], now: Self.localTime(dayStart, hour: 12), timeZone: Self.zone
        )
        // Exact slot 2 (00:10)
        #expect(model.selection(at: Self.localTime(dayStart, hour: 0, minute: 10)).batterySoc == 74)
        // Nearby slot 4 (00:20, 10 min away)
        #expect(model.selection(at: Self.localTime(dayStart, hour: 0, minute: 20)).batterySoc == 74)
        // Far slot 8 (00:40, 30 min away) -> nil
        #expect(model.selection(at: Self.localTime(dayStart, hour: 0, minute: 40)).batterySoc == nil)
    }

    @Test("Zoom clamps to day bounds, enforces 1-hour minimum, and snaps back to full day")
    func zoomAndPanClampWithinBounds() throws {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let dayEnd = dayStart.addingTimeInterval(24 * 3600)
        let bounds = dayStart ... dayEnd

        // 2x zoom centered at noon -> 6 AM to 6 PM (12h span)
        let zoomed = try #require(DayChartZoom.zoomedRange(from: bounds, bounds: bounds, magnification: 2.0))
        #expect(abs(zoomed.lowerBound.timeIntervalSince(dayStart) - 6 * 3600) < 1)
        #expect(abs(zoomed.upperBound.timeIntervalSince(dayStart) - 18 * 3600) < 1)

        // Pan forward by 100% of 12h span -> clamps to [12 PM, 12 AM] keeping 12h span
        let panned = DayChartZoom.pannedRange(from: zoomed, bounds: bounds, fractionDelta: 1.0)
        #expect(abs(panned.lowerBound.timeIntervalSince(dayStart) - 12 * 3600) < 1)
        #expect(panned.upperBound == dayEnd)

        // Extreme zoom clamps to minimum 1-hour span
        let maxZoom = try #require(DayChartZoom.zoomedRange(from: bounds, bounds: bounds, magnification: 100.0))
        #expect(abs(maxZoom.upperBound.timeIntervalSince(maxZoom.lowerBound) - 3600) < 1)

        // Zooming back out snaps to nil (full day)
        #expect(DayChartZoom.zoomedRange(from: zoomed, bounds: bounds, magnification: 0.5) == nil)
    }
}
