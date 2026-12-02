import Foundation
@testable import PWUsageCore
import Testing

@Suite("Today's Energy snapshot")
struct TodayEnergySnapshotTests {
    let now = Date(timeIntervalSince1970: 1_792_008_000)
    func snapshot() -> TodayEnergySnapshot {
        TodayEnergySnapshot(siteID: "home", siteName: "Home", timezone: "America/Chicago", fetchedAt: now,
                            energy: TodayEnergy(
                                localDate: TodayEnergySnapshot.localDate(now, timezone: "America/Chicago"),
                                homeKwh: 12, solarKwh: 18, gridNetKwh: -4,
                                batteryNetKwh: -2, energyDataThrough: now))
    }

    @Test func sourceAgeAndSiteMidnightControlAvailability() {
        let value = snapshot()
        #expect(value.availability(at: now) == .current)
        #expect(value.availability(at: now.addingTimeInterval(3601)) == .stale)
        #expect(value.availability(at: now.addingTimeInterval(86400)) == .missing)
        #expect(value.availability(at: now.addingTimeInterval(-1)) == .missing)
    }

    @Test func missingSourcesAndInvalidNumbersAreUnknown() {
        var value = snapshot()
        value.energy.energyDataThrough = nil
        #expect(value.availability(at: now) == .missing)
        value = snapshot()
        value.energy.homeKwh = -.infinity
        #expect(value.availability(at: now) == .missing)
    }

    @Test func optionalCostSurvivesLegacySnapshotsAndRejectsInvalidAmounts() throws {
        let legacy = try JSONEncoder().encode(snapshot())
        #expect(try JSONDecoder().decode(TodayEnergySnapshot.self, from: legacy).todayCost == nil)
        var cost = TodayEnergyCost(netCost: -2.5, importCharges: 0, exportCredits: 2.5, currency: "EUR")
        #expect(cost.isValid)
        cost.netCost = 2.5
        #expect(!cost.isValid)
        cost.netCost = -.infinity
        #expect(!cost.isValid)
    }

    @Test func daylightSavingMidnightUsesSiteTimezone() throws {
        let start = try #require(ISO8601DateFormatter().date(from: "2026-11-01T05:00:00Z"))
        let source = start.addingTimeInterval(24 * 3600)
        let value = TodayEnergySnapshot(siteID: "home", siteName: "Home", timezone: "America/Chicago", fetchedAt: start,
                                        energy: TodayEnergy(localDate: "2026-11-01", homeKwh: 1, solarKwh: 0,
                                                            gridNetKwh: 1, batteryNetKwh: 0, energyDataThrough: source))
        #expect(value.nextMidnight == start.addingTimeInterval(25 * 3600))
        #expect(value.availability(at: source) == .current)
        #expect(value.availability(at: start.addingTimeInterval(25 * 3600)) == .missing)
    }

    @Test func batteryChargeUsesItsOwnSourceAndExpiresIndependently() {
        var value = snapshot()
        value.batteryStateOfCharge = 78
        value.batteryStateOfChargeAt = now.addingTimeInterval(-2 * 3600)
        #expect(value.stateOfCharge(at: now) == 78)
        #expect(value.stateOfCharge(at: now.addingTimeInterval(1)) == nil)
        #expect(value.availability(at: now.addingTimeInterval(1)) == .current)
        value.batteryStateOfChargeAt = now.addingTimeInterval(1)
        #expect(value.stateOfCharge(at: now) == nil)
        value.batteryStateOfChargeAt = nil
        #expect(value.stateOfCharge(at: now) == nil)
        value.batteryStateOfChargeAt = now
        value.batteryStateOfCharge = 101
        #expect(value.stateOfCharge(at: now) == nil)
    }

    private func chicagoMidnight(_ date: Date) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/Chicago") ?? .current
        return calendar.startOfDay(for: date)
    }

    /// A day whose first `readingSlots` slots carry readings on every series; the rest are empty.
    private func flowDay(day: String, dayStart: Date, readingSlots: Int) -> EnergyFlowDay {
        func series(_ value: (Int) -> Float) -> [Float?] {
            (0 ..< 288).map { $0 < readingSlots ? value($0) : nil }
        }
        return EnergyFlowDay(
            day: day, dayStart: dayStart,
            solarWh: series { Float($0 * 10) }, loadWh: series { Float(500 + $0) },
            gridWh: series { Float(-$0) }, batteryWh: series { Float($0 % 5) },
            batterySoc: series { Float(40 + $0 % 50) }
        )
    }

    private func forecast(from start: Date) -> [SolarForecastInterval] {
        (0 ..< 3).map { index in
            let periodStart = start.addingTimeInterval(Double(index) * 3600)
            return SolarForecastInterval(
                periodStart: periodStart, periodEnd: periodStart.addingTimeInterval(3600),
                powerKw: Double(index + 1) * 2.5, cautiousPowerKw: 1.9
            )
        }
    }

    @Test func snapshotRoundTripsFlowDayAndForecast() throws {
        var value = snapshot()
        let dayStart = chicagoMidnight(now)
        value.flowDay = flowDay(day: value.energy.localDate, dayStart: dayStart, readingSlots: 288)
        value.solarForecast = forecast(from: dayStart.addingTimeInterval(8 * 3600))
        let data = try JSONEncoder().encode(value)
        #expect(data.count < 30_000)
        let decoded = try JSONDecoder().decode(TodayEnergySnapshot.self, from: data)
        #expect(decoded == value)
    }

    @Test func legacySnapshotWithoutFlowStillDecodes() throws {
        let localDate = TodayEnergySnapshot.localDate(now, timezone: "America/Chicago")
        let json = """
        {"version":2,"siteID":"home","siteName":"Home","timezone":"America/Chicago",
         "fetchedAt":\(now.timeIntervalSinceReferenceDate),
         "energy":{"localDate":"\(localDate)","homeKwh":12,"solarKwh":18,"gridNetKwh":-4,
           "batteryNetKwh":-2,"todayComplete":true,"energyDataThrough":\(now.timeIntervalSinceReferenceDate)}}
        """
        let decoded = try JSONDecoder().decode(TodayEnergySnapshot.self, from: Data(json.utf8))
        #expect(decoded.flowDay == nil)
        #expect(decoded.solarForecast == nil)
        #expect(decoded.availability(at: now) == .current)
    }

    @Test func sparklinesIgnoreAnotherDaysRecord() {
        var value = snapshot()
        let yesterdayDate = now.addingTimeInterval(-86400)
        let yesterday = TodayEnergySnapshot.localDate(yesterdayDate, timezone: "America/Chicago")
        value.flowDay = flowDay(day: yesterday, dayStart: chicagoMidnight(yesterdayDate), readingSlots: 144)
        value.solarForecast = forecast(from: chicagoMidnight(yesterdayDate))
        #expect(value.sparklines == .empty)
        #expect(value.flowDayIsBehind)
    }

    @Test func sparklinesMatchDashboardForToday() {
        var value = snapshot()
        let dayStart = chicagoMidnight(now)
        let day = flowDay(day: value.energy.localDate, dayStart: dayStart, readingSlots: 180)
        let intervals = forecast(from: dayStart.addingTimeInterval(8 * 3600))
        value.flowDay = day
        value.solarForecast = intervals
        #expect(value.sparklines == PowerSparklines.daySoFar(day: day, solarForecast: intervals))
        #expect(value.sparklines != .empty)
    }

    @Test func flowDayIsBehindTracksLastReading() {
        var value = snapshot()
        let noon = chicagoMidnight(now).addingTimeInterval(12 * 3600)
        value.energy.energyDataThrough = noon
        value.flowDay = flowDay(day: value.energy.localDate, dayStart: chicagoMidnight(now), readingSlots: 144)
        #expect(!value.flowDayIsBehind)
        value.energy.energyDataThrough = noon.addingTimeInterval(300)
        #expect(value.flowDayIsBehind)
        value.flowDay = nil
        #expect(value.flowDayIsBehind)
    }

    @Test func dayRecordConversion() throws {
        let dayStart = chicagoMidnight(now)
        let record = SiteDayRecord(
            day: "2026-10-14", dayStart: dayStart, status: .open, fetchedAt: nil,
            solarWh: [1.5, nil, 3], loadWh: [2, nil, 4], gridWh: [-1, nil, 0],
            batteryWh: [0, 0.25, nil], batterySoc: [50, nil, 52]
        )
        let converted = try #require(EnergyFlowDay(record: record))
        #expect(converted.day == "2026-10-14")
        #expect(converted.dayStart == dayStart)
        #expect(converted.solarWh == [1.5, nil, 3])
        #expect(converted.batteryWh == [0, 0.25, nil])
        #expect(converted.batterySoc == [50, nil, 52])
        let missing = SiteDayRecord(
            day: "2026-10-14", dayStart: dayStart, status: .missing, fetchedAt: nil, solarWh: []
        )
        #expect(EnergyFlowDay(record: missing) == nil)
    }
}
