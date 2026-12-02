import Foundation
@testable import PWUsageCore
import Testing

@Suite("Today Energy Snapshot Projection")
struct TodayEnergySnapshotProjectionTests {
    private static let chicago = TimeZone(identifier: "America/Chicago") ?? .gmt
    private static let site = TodayEnergySnapshot.SiteMetadata(
        id: "site-1",
        name: "Home",
        timezone: "America/Chicago",
        currency: "USD"
    )

    private static func chicagoMidnight(_ year: Int, _ month: Int, _ day: Int) throws -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = chicago
        return try #require(calendar.date(from: DateComponents(year: year, month: month, day: day)))
    }

    private static func makeTimeline() -> SiteTariffsTimelineResponse {
        let windows = [
            TimePeriodWindowInput(
                touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0,
                buyRate: 0.12, sellRate: 0.04
            )
        ]
        let period = TariffPeriodDTO(
            periodId: 1,
            tariffId: 10,
            name: "Flat Plan",
            version: 1,
            source: .manual,
            effectiveFrom: "2026-01-01",
            effectiveTo: nil,
            isCurrentToday: true,
            updatedBy: nil,
            seasons: [
                TariffSeasonInput(
                    name: "All Year",
                    fromMonth: 1,
                    toMonth: 12,
                    weekdayPeriods: windows,
                    weekendPeriods: windows
                )
            ]
        )
        return SiteTariffsTimelineResponse(
            version: 2,
            siteId: "site-1",
            timezone: "America/Chicago",
            currency: "USD",
            periods: [period],
            referencePeriods: [],
            battery: nil,
            reattribution: nil,
            holidayDates: [],
            teslaSync: TeslaSyncDTO(
                latestTariffId: nil,
                latestTariffName: nil,
                latestUpdatedAt: nil,
                activeManualUpdatedAt: nil,
                differsFromActiveManual: false,
                syncAvailable: false,
                syncUnavailableReason: nil,
                lastSync: nil
            )
        )
    }

    private static func makeDay(dayStart: Date, slots: Int) -> SiteDayRecord {
        var solarWh = [Double?](repeating: nil, count: 288)
        var loadWh = [Double?](repeating: nil, count: 288)
        var gridWh = [Double?](repeating: nil, count: 288)
        var batteryWh = [Double?](repeating: nil, count: 288)
        var batterySoc = [Double?](repeating: nil, count: 288)
        for slot in 0 ..< slots {
            solarWh[slot] = 250
            loadWh[slot] = 100
            gridWh[slot] = -100
            batteryWh[slot] = 50
            batterySoc[slot] = 65
        }
        return SiteDayRecord(
            day: "2026-10-14",
            dayStart: dayStart,
            status: .open,
            fetchedAt: dayStart.addingTimeInterval(TimeInterval(slots) * 300),
            solarWh: solarWh,
            loadWh: loadWh,
            gridWh: gridWh,
            batteryWh: batteryWh,
            batterySoc: batterySoc
        )
    }

    @Test("Assembles snapshot with totals, cost, live SoC, flowDay, filtered forecast, and sparklines")
    func assemblesFullSnapshot() throws {
        let dayStart = try Self.chicagoMidnight(2026, 10, 14)
        let now = dayStart.addingTimeInterval(6 * 3600)
        let day = Self.makeDay(dayStart: dayStart, slots: 72)
        let power = MobileLivePowerResponse(
            siteID: "site-1",
            live: MobileLiveResponse.Live(solarPower: 3_000, loadPower: 1_200, batteryPower: -600, gridPower: -1_200),
            stateOfCharge: 81,
            sources: MobileLivePowerResponse.Sources(
                liveStatusAt: now.addingTimeInterval(-60),
                stateOfChargeAt: now.addingTimeInterval(-60)
            )
        )
        let forecast = [
            SolarForecastInterval(periodStart: dayStart.addingTimeInterval(-3600), periodEnd: dayStart, powerKw: 1.0),
            SolarForecastInterval(
                periodStart: dayStart.addingTimeInterval(7 * 3600),
                periodEnd: dayStart.addingTimeInterval(15 * 3600),
                powerKw: 4.5
            )
        ]

        let snapshot = TodayEnergySnapshot.make(.init(
            site: Self.site, day: day, power: power,
            timeline: Self.makeTimeline(), solarForecast: forecast, now: now
        ))

        #expect(snapshot.siteID == "site-1")
        #expect(snapshot.energy.localDate == "2026-10-14")
        #expect(snapshot.energy.activeTariff == "All Year - Flat Plan")
        #expect(abs(snapshot.energy.solarKwh - 18.0) < 1e-9)
        #expect(abs(snapshot.energy.homeKwh - 7.2) < 1e-9)
        #expect(abs(snapshot.energy.gridNetKwh - -7.2) < 1e-9)
        #expect(abs(snapshot.energy.batteryNetKwh - -3.6) < 1e-9)
        #expect(snapshot.energy.todayComplete)
        #expect(snapshot.energy.energyDataThrough == dayStart.addingTimeInterval(71 * 300))

        let cost = try #require(snapshot.todayCost)
        #expect(cost.importCharges == 0)
        #expect(abs(cost.exportCredits - 7.2 * 0.04) < 1e-9)
        #expect(abs(cost.netCost - -7.2 * 0.04) < 1e-9)
        #expect(snapshot.batteryStateOfCharge == 81)
        #expect(snapshot.batteryStateOfChargeAt == now.addingTimeInterval(-60))
        #expect(snapshot.solarForecast?.count == 1)
        #expect(snapshot.availability(at: now) == .current)
        #expect(!snapshot.flowDayIsBehind)
        #expect(snapshot.sparklines == PowerSparklines.daySoFar(day: day, solarForecast: [forecast[1]]))
        #expect(PowerSparklines.recent(day: day).solar != nil)
        #expect(PowerSparklines.batteryCharge(day: day)?.values.last == 0.65)
    }

    @Test("Falls back to SiteDayRecord SoC when power is absent or stale, and omits cost without timeline")
    func coldWidgetFallback() throws {
        let dayStart = try Self.chicagoMidnight(2026, 10, 14)
        let slotTime = dayStart.addingTimeInterval(10 * 300)
        let now = slotTime.addingTimeInterval(600)

        var solarWh = [Double?](repeating: nil, count: 288)
        var batterySoc = [Double?](repeating: nil, count: 288)
        for slot in 0 ... 10 {
            solarWh[slot] = 100
            batterySoc[slot] = 58
        }
        let day = SiteDayRecord(
            day: "2026-10-14",
            dayStart: dayStart,
            status: .open,
            fetchedAt: now,
            solarWh: solarWh,
            batterySoc: batterySoc
        )

        let stalePower = MobileLivePowerResponse(
            siteID: "site-1",
            live: MobileLiveResponse.Live(solarPower: 0, loadPower: 0, batteryPower: 0, gridPower: 0),
            stateOfCharge: 99,
            sources: MobileLivePowerResponse.Sources(
                liveStatusAt: now.addingTimeInterval(-3 * 3600),
                stateOfChargeAt: now.addingTimeInterval(-3 * 3600)
            )
        )

        let snapshot = TodayEnergySnapshot.make(
            site: Self.site,
            day: day,
            power: stalePower,
            timeline: nil,
            now: now
        )
        #expect(snapshot.todayCost == nil)
        #expect(snapshot.energy.activeTariff == nil)
        #expect(abs(snapshot.energy.solarKwh - 1.1) < 1e-9)
        #expect(snapshot.batteryStateOfCharge == 58)
        #expect(snapshot.batteryStateOfChargeAt == slotTime)
    }

    @Test("Resets totals and flowDay when day record belongs to yesterday after midnight rollover")
    func resetsAfterMidnightRollover() throws {
        let yesterdayStart = try Self.chicagoMidnight(2026, 10, 13)
        let now = try Self.chicagoMidnight(2026, 10, 14).addingTimeInterval(300)
        let yesterday = SiteDayRecord(
            day: "2026-10-13",
            dayStart: yesterdayStart,
            status: .complete,
            final: true,
            fetchedAt: yesterdayStart.addingTimeInterval(86_000),
            solarWh: Array(repeating: 100, count: 288)
        )

        let snapshot = TodayEnergySnapshot.make(
            site: Self.site,
            day: yesterday,
            timeline: Self.makeTimeline(),
            now: now
        )
        #expect(snapshot.energy.localDate == "2026-10-14")
        #expect(snapshot.energy.solarKwh == 0)
        #expect(snapshot.energy.energyDataThrough == nil)
        #expect(snapshot.todayCost == nil)
        #expect(snapshot.flowDay == nil)
        #expect(snapshot.availability(at: now) == .missing)
    }
}
