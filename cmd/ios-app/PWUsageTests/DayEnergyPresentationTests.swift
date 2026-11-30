import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Day energy presentation")
struct DayEnergyPresentationTests {
    private let timeZone = TimeZone(identifier: "America/Chicago") ?? .gmt

    private func kwhSlot(_ kilowatts: Double?) -> Float? { kilowatts.map { Float($0 * 1000 / 12) } }

    /// The chart point at 5-minute `slot` of the day, built the way the screen builds it: from a day of 5-minute slots.
    private func point(slot: Int, solar: Double?, load: Double?, grid: Double?, battery: Double?)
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
    private func readout(_ point: DayChartPoint) -> String {
        DayEnergyPresentation.readout(point: point, timeZone: timeZone, locale: Locale(identifier: "en_US"))
            .replacingOccurrences(of: "\u{202F}", with: " ")
    }

    @Test func readoutListsEverySeries() throws {
        let point = try #require(point(slot: 121, solar: 3, load: 2, grid: -0.5, battery: 0.4))
        #expect(readout(point)
            == "10:05 AM · Solar 3.0 kW · Home 2.0 kW · Grid −0.5 kW · Battery 0.4 kW")
    }

    @Test func readoutShowsMissingValuesAsDash() throws {
        let point = try #require(point(slot: 156, solar: nil, load: 1.5, grid: nil, battery: nil))
        #expect(readout(point)
            == "1:00 PM · Solar — · Home 1.5 kW · Grid — · Battery —")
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
}
