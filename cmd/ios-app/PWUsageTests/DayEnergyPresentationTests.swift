import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Day energy presentation")
struct DayEnergyPresentationTests {
    private let timeZone = TimeZone(identifier: "America/Chicago") ?? .gmt

    private func kwhSlot(_ kilowatts: Double?) -> Float? { kilowatts.map { Float($0 * 1000 / 12) } }

    /// The chart point at 5-minute `slot` of the day, built the way the screen builds it: from a day of 5-minute slots.
    private func chartPoint(slot: Int, solar: Double?, load: Double?, grid: Double?, battery: Double?)
        -> DayChartPoint? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let dayStart = calendar.date(from: DateComponents(year: 2027, month: 1, day: 15)) ?? .now
        func series(_ kilowatts: Double?) -> [Float?] {
            (0 ... slot).map { $0 == slot ? kwhSlot(kilowatts) : nil }
        }
        let day = EnergyFlowDay(
            day: "2027-01-15", dayStart: dayStart, solarWh: series(solar), loadWh: series(load),
            gridWh: series(grid), batteryWh: series(battery), batterySoc: []
        )
        let model = DayChartModel(day: day, forecast: [], now: dayStart.addingTimeInterval(86_000), timeZone: timeZone)
        return model.points.last
    }

    /// The readout in a fixed locale, with the narrow no-break space before AM/PM made a plain space.
    private func readout(_ point: DayChartPoint?, at time: Date? = nil, forecastKw: Double? = nil)
        -> DayEnergyPresentation.Readout {
        let selection = DayChartSelection(
            time: point?.time ?? time ?? .distantPast, point: point, forecastKw: forecastKw
        )
        let readout = DayEnergyPresentation.readout(
            selection: selection, timeZone: timeZone, locale: Locale(identifier: "en_US")
        )
        return .init(
            time: readout.time.replacingOccurrences(of: "\u{202F}", with: " "),
            values: readout.values, forecast: readout.forecast
        )
    }

    @Test func readoutListsEverySeriesWithTileArrows() throws {
        let point = try #require(chartPoint(slot: 121, solar: 3, load: 2, grid: -0.5, battery: 0.4))
        let readout = readout(point)
        #expect(readout.time == "10:05 AM")
        // Like the tiles: ↓ grid import or battery discharge, ↑ export or charge (stored battery is + charge).
        #expect(readout.values.map(\.series) == [.solar, .usage, .grid, .battery])
        #expect(readout.values.map(\.text) == ["3.0 kW", "2.0 kW", "↑ 0.5 kW", "↑ 0.4 kW"])
    }

    @Test func readoutArrowsImportAndDischargeDown() throws {
        let point = try #require(chartPoint(slot: 121, solar: 0, load: 4, grid: 1.5, battery: -2.5))
        #expect(readout(point).values.map(\.text) == ["0.0 kW", "4.0 kW", "↓ 1.5 kW", "↓ 2.5 kW"])
    }

    @Test func readoutAddsTheForecastOverReadings() throws {
        let point = try #require(chartPoint(slot: 121, solar: 3, load: 2, grid: 0, battery: 0))
        let readout = readout(point, forecastKw: 2.5)
        #expect(readout.values.count == 4)
        #expect(readout.forecast == "2.5 kW")
    }

    @Test func readoutPastNowShowsOnlyTheForecast() throws {
        let point = try #require(chartPoint(slot: 156, solar: 1, load: 1, grid: 0, battery: 0))
        let readout = readout(nil, at: point.time, forecastKw: 3)
        #expect(readout.time == "1:00 PM")
        #expect(readout.values.isEmpty)
        #expect(readout.forecast == "3.0 kW")
    }

    @Test func readoutShowsMissingValuesAsDash() throws {
        let point = try #require(chartPoint(slot: 156, solar: nil, load: 1.5, grid: nil, battery: nil))
        let readout = readout(point)
        #expect(readout.time == "1:00 PM")
        #expect(readout.values.map(\.text) == ["—", "1.5 kW", "—", "—"])
    }

    @Test func accessibilitySummaryNamesTodaysTotals() {
        let totals = DayEnergyTotals(
            solarWh: 18200, loadWh: 24600, importWh: 9000, exportWh: 2600, chargeWh: 0, dischargeWh: 0
        )
        #expect(DayEnergyPresentation.accessibilitySummary(totals: totals)
            == "Today: Solar 18.2 kWh, Home 24.6 kWh")
    }

    @Test func aMissingSlotSplitsASeriesIntoTwoRuns() {
        func point(_ slot: Int, _ solar: Double?) -> DayChartPoint? {
            let day = EnergyFlowDay(
                day: "2027-01-15", dayStart: Date(timeIntervalSince1970: 1_800_000_000),
                solarWh: (0 ... slot).map { $0 == slot ? solar.map { Float($0) } : nil },
                loadWh: Array(repeating: 1, count: slot + 1), gridWh: [], batteryWh: [], batterySoc: []
            )
            return DayChartModel(day: day, forecast: [], now: .distantPast, timeZone: .gmt).points.last
        }
        let points = [point(0, 1), point(1, 2), point(2, nil), point(3, 4)].compactMap(\.self)
        let runs = DayChartRuns.split(points) { $0.solarKw }
        let kilowatts = runs.map { $0.map(\.kilowatts) }
        let expected: [[Double]] = [[0.012, 0.024], [0.048]]
        #expect(kilowatts == expected)
        #expect(DayChartRuns.split(points) { $0.loadKw }.count == 1)
    }

    @Test func readoutRespectsVisibleSeriesAndForecastToggleAndBatterySoc() throws {
        let point = try #require(chartPoint(slot: 121, solar: 3, load: 2, grid: 1, battery: -0.5))
        let selection = DayChartSelection(time: point.time, point: point, forecastKw: 2.8, batterySoc: 72.6)
        let readout = DayEnergyPresentation.readout(
            selection: selection,
            timeZone: timeZone,
            visibleSeries: [.solar, .battery],
            includeForecast: false,
            locale: Locale(identifier: "en_US")
        )
        #expect(readout.values.map(\.series) == [.solar, .battery])
        #expect(readout.forecast == nil)
        #expect(readout.batterySoc == "73%")
    }

    @Test func navigationAndHeaderTitlesFormatTodayYesterdayAndPastDates() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let locale = Locale(identifier: "en_US")
        let today = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 11, hour: 15)))
        let todayStart = calendar.startOfDay(for: today)
        let yesterday = try #require(calendar.date(byAdding: .day, value: -1, to: todayStart))
        let earlierThisYear = try #require(calendar.date(from: DateComponents(year: 2026, month: 11, day: 8)))
        let priorYear = try #require(calendar.date(from: DateComponents(year: 2025, month: 12, day: 25)))

        #expect(DayEnergyPresentation.navigationTitle(
            for: todayStart, now: today, timeZone: timeZone, locale: locale
        ) == "Today")
        #expect(DayEnergyPresentation.navigationTitle(
            for: yesterday, now: today, timeZone: timeZone, locale: locale
        ) == "Yesterday")
        #expect(DayEnergyPresentation.navigationTitle(
            for: earlierThisYear, now: today, timeZone: timeZone, locale: locale
        ) == "Nov 8")
        #expect(DayEnergyPresentation.navigationTitle(
            for: priorYear, now: today, timeZone: timeZone, locale: locale
        ) == "Dec 25, 2025")

        #expect(DayEnergyPresentation.dateHeaderTitle(
            for: priorYear, now: today, timeZone: timeZone, locale: locale
        ).contains("2025"))
        #expect(!DayEnergyPresentation.dateHeaderTitle(
            for: todayStart, now: today, timeZone: timeZone, locale: locale
        ).contains("2026"))
    }
}
