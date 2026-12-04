import Foundation
import PWUsageCore
import Testing

@Suite("Power Sparklines")
struct PowerSparklinesTests {
    private let dayStart = Date(timeIntervalSince1970: 1_750_000_000)

    private func wattHours(_ kilowatts: Double) -> Float {
        Float(kilowatts * 1000 / 12)
    }

    @Test("Recent window normalizes the trailing slots and keeps peak at 1.0")
    func normalizesRecentWindow() throws {
        // 40 slots of solar ramping 0.1 ... 4.0 kW; default 36-slot window drops the first 4 slots.
        let solar = (1 ... 40).map { wattHours(Double($0) * 0.1) }
        let load = Array(repeating: wattHours(1.0), count: 40)
        let grid = Array(repeating: Float(0), count: 40)
        let battery = (1 ... 40).map { wattHours(-Double($0) * 0.05) }
        let day = EnergyFlowDay(
            day: "2026-06-15", dayStart: dayStart,
            solarWh: solar, loadWh: load, gridWh: grid, batteryWh: battery, batterySoc: []
        )

        let sparklines = PowerSparklines.recent(day: day)
        let solarLine = try #require(sparklines.solar)
        #expect(solarLine.values.count == PowerSparklines.defaultRecentWindowSlots)
        #expect(abs((solarLine.values.first ?? 0) - 0.125) < 0.001)
        #expect(abs((solarLine.values.last ?? 0) - 1.0) < 0.001)
        // Grid is flat zero -> omitted.
        #expect(sparklines.grid == nil)
        // Negative batteryWh uses magnitude -> positive normalized curve.
        let batteryLine = try #require(sparklines.battery)
        #expect(batteryLine.values.count == PowerSparklines.defaultRecentWindowSlots)
        #expect(abs((batteryLine.values.last ?? 0) - 1.0) < 0.001)
    }

    @Test("Day so far spans from midnight and downsamples long days to maxPoints")
    func daySoFarDownsamples() throws {
        // 144 slots (12 hours): 0 for first 6 hours, 4 kW for last 6 hours.
        let solar = Array(repeating: Float(0), count: 72) + Array(repeating: wattHours(4.0), count: 72)
        let load = Array(repeating: wattHours(1.0), count: 144)
        let grid = Array(repeating: Float(0), count: 144)
        let battery = Array(repeating: wattHours(-2.0), count: 144)
        let day = EnergyFlowDay(
            day: "2026-06-15", dayStart: dayStart,
            solarWh: solar, loadWh: load, gridWh: grid, batteryWh: battery, batterySoc: []
        )

        let sparklines = PowerSparklines.daySoFar(day: day)
        let solarLine = try #require(sparklines.solar)
        #expect(solarLine.values.count == PowerSparklines.defaultDayMaxPoints)
        #expect(solarLine.values.first == 0)
        #expect(abs((solarLine.values.last ?? 0) - 1.0) < 0.001)
        #expect(sparklines.grid == nil)
        let homeLine = try #require(sparklines.home)
        #expect(homeLine.values.count == PowerSparklines.defaultDayMaxPoints)
    }

    @Test("Applies minimum scale floor so small flows stay visually quiet")
    func minimumScaleFloor() throws {
        // 250 W peak is half the 500 W floor -> peaks at 0.5, not 1.0.
        let line = try #require(PowerSparkline(kilowatts: [0.1, 0.25]))
        #expect(abs(line.values[0] - 0.2) < 0.001)
        #expect(abs(line.values[1] - 0.5) < 0.001)
    }

    @Test("Omits sparklines at or below the 50 W noise floor or with fewer than 2 points")
    func omitsNoiseAndShortSeries() {
        #expect(PowerSparkline(kilowatts: []) == nil)
        #expect(PowerSparkline(kilowatts: [2.0]) == nil)
        #expect(PowerSparkline(kilowatts: [0.0, 0.04, 0.05]) == nil)
    }

    @Test("Appends current live reading only when newer than the last recorded slot")
    func appendsNewerLiveReading() throws {
        let day = EnergyFlowDay(
            day: "2026-06-15", dayStart: dayStart,
            solarWh: [wattHours(1.0), wattHours(2.0)],
            loadWh: [wattHours(0.5), wattHours(0.5)],
            gridWh: [nil, nil],
            batteryWh: [wattHours(-1.0), wattHours(-1.5)],
            batterySoc: []
        )
        let live = MobileLivePowerResponse.Live(
            solarPower: 4_000, loadPower: 1_000, batteryPower: 2_000, gridPower: 0
        )

        // Slot 1 starts at dayStart + 300s; live at +600s is newer -> appended (3 points, peak 4 kW).
        let newer = PowerSparklines.recent(
            day: day, live: live, liveAt: dayStart.addingTimeInterval(600)
        )
        let solarNewer = try #require(newer.solar)
        #expect(solarNewer.values.count == 3)
        #expect(abs(solarNewer.values[0] - 0.25) < 0.001)
        #expect(abs(solarNewer.values[1] - 0.5) < 0.001)
        #expect(abs(solarNewer.values[2] - 1.0) < 0.001)

        // Live at +300s is not newer than slot 1's start -> not appended (2 points, peak 2 kW).
        let older = PowerSparklines.recent(
            day: day, live: live, liveAt: dayStart.addingTimeInterval(300)
        )
        let solarOlder = try #require(older.solar)
        #expect(solarOlder.values.count == 2)
        #expect(abs(solarOlder.values[1] - 1.0) < 0.001)
    }

    @Test("Battery charge uses fixed 0 to 100 percent scale, skips gaps, and appends newer charge")
    func batteryChargeSparkline() throws {
        let day = EnergyFlowDay(
            day: "2026-06-15", dayStart: dayStart,
            solarWh: [], loadWh: [], gridWh: [], batteryWh: [],
            batterySoc: [25, nil, 50, 70]
        )

        let line = try #require(PowerSparklines.batteryCharge(
            day: day,
            currentCharge: 75,
            currentChargeAt: dayStart.addingTimeInterval(4 * 300)
        ))
        #expect(line.values.count == 4)
        #expect(abs(line.values[0] - 0.25) < 0.001)
        #expect(abs(line.values[1] - 0.50) < 0.001)
        #expect(abs(line.values[2] - 0.70) < 0.001)
        #expect(abs(line.values[3] - 0.75) < 0.001)

        // Fewer than 2 readings produces no sparkline.
        let single = EnergyFlowDay(
            day: "2026-06-15", dayStart: dayStart,
            solarWh: [], loadWh: [], gridWh: [], batteryWh: [],
            batterySoc: [nil, 50, nil]
        )
        #expect(PowerSparklines.batteryCharge(day: single) == nil)
    }

    @Test("Solar forecast shares Y scale on recent window and extends Today so far to sunset")
    func solarForecastOverlay() throws {
        // 6 hours of actual solar (2.0 kW); forecast runs 12 hours and peaks at 4.0 kW.
        let solar = Array(repeating: wattHours(2.0), count: 72)
        let day = EnergyFlowDay(
            day: "2026-06-15", dayStart: dayStart,
            solarWh: solar, loadWh: solar, gridWh: [], batteryWh: [], batterySoc: []
        )
        let forecast = [
            SolarForecastInterval(
                periodStart: dayStart,
                periodEnd: dayStart.addingTimeInterval(12 * 3600),
                powerKw: 4.0
            )
        ]

        let recent = PowerSparklines.recent(day: day, solarForecast: forecast)
        let recentSolar = try #require(recent.solar)
        #expect(recentSolar.valuesSpan == 1)
        // Actual 2 kW sits at 0.5 against the 4 kW forecast peak.
        #expect(abs((recentSolar.values.last ?? 0) - 0.5) < 0.001)
        let recentRef = try #require(recentSolar.reference)
        #expect(abs((recentRef.last ?? 0) - 1.0) < 0.001)

        let today = PowerSparklines.daySoFar(day: day, solarForecast: forecast)
        let todaySolar = try #require(today.solar)
        // 6 hours actual out of 12 hours forecast -> valuesSpan ~ 0.5.
        #expect(abs(todaySolar.valuesSpan - 0.5) < 0.02)
        #expect(abs((todaySolar.values.last ?? 0) - 0.5) < 0.001)
        let todayRef = try #require(todaySolar.reference)
        #expect(todayRef.count == PowerSparklines.defaultDayMaxPoints)
        #expect(abs((todayRef.last ?? 0) - 1.0) < 0.001)
    }
}
