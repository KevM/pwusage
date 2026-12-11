import Foundation
@testable import PWUsageCore
import Testing

@Suite("EV charge local notification planner")
struct EvChargeNotificationPlannerTests {
    private let formatter: ISO8601DateFormatter = {
        let fmt = ISO8601DateFormatter()
        fmt.formatOptions = [.withInternetDateTime]
        return fmt
    }()

    private func makeForecast(
        hasCalendars: Bool = true,
        startAt: String,
        deadlineAt: String,
        savings: Double = 3.40
    ) -> EvCalendarForecast {
        let charge1 = EvPlannedChargeSession(
            startAt: startAt, endAt: deadlineAt, deadlineAt: deadlineAt, wallKwh: 28,
            fromSocPct: 40, toSocPct: 80, periodName: "Super Off-Peak",
            estimatedCost: 2.50, baselineCost: 2.50 + savings, estimatedSavings: savings,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 28, coveredThroughDate: "2026-12-09"
        )
        let vehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: 40, source: "manual", confidence: "anchored", recordedAt: "2026-12-07T12:00:00Z"
            ),
            status: "charge_planned", total10DayWallKwh: 31, coveredDays: 10,
            dailyTotals: [EvDailyDrivingTotal(date: "2026-12-08", totalWallKwh: 18, tripCount: 1)],
            charge1: charge1
        )
        return EvCalendarForecast(
            siteId: "site-1", timeZone: "UTC", currencyCode: "USD", hasCalendars: hasCalendars,
            subscriptions: [], vehicles: [vehicle],
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: true, totalPlannedWallKwh: 28, totalEstimatedCost: 2.50,
                totalExportCushionKwh: 0, totalGridKwh: 28, currencyCode: "USD"
            ),
            generatedAt: "2026-12-07T12:00:00Z"
        )
    }

    @Test("Schedules once per cycle inside 48h and shifts out of quiet hours")
    func schedulesAndRespectsQuietHours() throws {
        // Charge starts at 23:30Z -> preferred 22:30Z (in quiet hours 22:00..07:00) -> nudged to 21:00Z.
        let forecast = makeForecast(
            startAt: "2026-12-07T23:30:00Z",
            deadlineAt: "2026-12-08T08:00:00Z"
        )
        let now = try #require(formatter.date(from: "2026-12-07T18:00:00Z"))
        let planned = EvChargeNotificationPlanner.planNotifications(
            siteID: "site-1",
            forecast: forecast,
            now: now,
            deliveredCycleKeys: []
        )
        let req = try #require(planned.first)
        #expect(req.cycleKey == "site-1:car-1:2026-12-08T08:00")
        #expect(req.fireDate == formatter.date(from: "2026-12-07T21:00:00Z"))
        #expect(req.deepLinkURL.absoluteString == "pwusage://smart-shift?siteId=site-1&jobId=car-1")
        #expect(req.body.hasPrefix("Plug in at "))
        #expect(req.body.contains("to charge to 80%"))
        #expect(!req.body.contains("kWh"))
        #expect(!req.body.contains("tonight"))
        #expect(!req.body.contains("miles"))

        // Second planning pass with same cycleKey delivered produces nothing.
        let deduped = EvChargeNotificationPlanner.planNotifications(
            siteID: "site-1",
            forecast: forecast,
            now: now,
            deliveredCycleKeys: [req.cycleKey]
        )
        #expect(deduped.isEmpty)
    }

    @Test("Skips deadlines further than 48 hours out")
    func skipsFarDeadlines() throws {
        let forecast = makeForecast(
            startAt: "2026-12-10T01:00:00Z",
            deadlineAt: "2026-12-10T08:00:00Z"
        )
        let now = try #require(formatter.date(from: "2026-12-07T12:00:00Z"))
        let planned = EvChargeNotificationPlanner.planNotifications(
            siteID: "site-1",
            forecast: forecast,
            now: now,
            deliveredCycleKeys: []
        )
        #expect(planned.isEmpty)
    }

    @Test("Skips unactionable reminder when quiet-hours deferral passes latest feasible start")
    func skipsQuietHoursDeferralPastLatestFeasibleStart() throws {
        // 4-hour charge (01:00..05:00) before 08:00 departure -> latest feasible start is 04:00.
        // At 23:00 (inside quiet hours), evening 21:00 has passed and morning 07:00 is past 04:00.
        let charge1 = EvPlannedChargeSession(
            startAt: "2026-12-08T01:00:00Z", endAt: "2026-12-08T05:00:00Z", deadlineAt: "2026-12-08T08:00:00Z",
            wallKwh: 28, fromSocPct: 40, toSocPct: 80, periodName: "Super Off-Peak",
            estimatedCost: 2.50, baselineCost: 5.90, estimatedSavings: 3.40,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 28, coveredThroughDate: "2026-12-09"
        )
        let base = makeForecast(startAt: "2026-12-08T01:00:00Z", deadlineAt: "2026-12-08T08:00:00Z")
        let vehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: base.vehicles[0].estimatedSoc,
            status: "planned", total10DayWallKwh: 31, coveredDays: 10,
            dailyTotals: base.vehicles[0].dailyTotals, charge1: charge1
        )
        let forecast = EvCalendarForecast(
            siteId: base.siteId, timeZone: "UTC", currencyCode: "USD", hasCalendars: true,
            subscriptions: [], vehicles: [vehicle], billSummary: base.billSummary, generatedAt: base.generatedAt
        )
        let now = try #require(formatter.date(from: "2026-12-07T23:00:00Z"))
        let planned = EvChargeNotificationPlanner.planNotifications(
            siteID: "site-1",
            forecast: forecast,
            now: now,
            deliveredCycleKeys: []
        )
        #expect(planned.isEmpty)
    }

    @Test("Skips reminder when quiet-hours deferral would fire after the priced charging window")
    func skipsQuietHoursDeferralPastPricedWindow() throws {
        // Recommended 23:00..00:00 off-peak session before 10:00 departure; at 21:30 the 21:00
        // pre-quiet slot has passed and deferring to 07:00 would miss the priced window entirely.
        let charge1 = EvPlannedChargeSession(
            startAt: "2026-12-07T23:00:00Z", endAt: "2026-12-08T00:00:00Z", deadlineAt: "2026-12-08T10:00:00Z",
            wallKwh: 10, fromSocPct: 60, toSocPct: 75, periodName: "Off-Peak",
            estimatedCost: 1.20, baselineCost: 3.90, estimatedSavings: 2.70,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 10, coveredThroughDate: "2026-12-08"
        )
        let base = makeForecast(startAt: "2026-12-07T23:00:00Z", deadlineAt: "2026-12-08T10:00:00Z")
        let vehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: base.vehicles[0].estimatedSoc,
            status: "planned", total10DayWallKwh: 10, coveredDays: 10,
            dailyTotals: base.vehicles[0].dailyTotals, charge1: charge1
        )
        let forecast = EvCalendarForecast(
            siteId: base.siteId, timeZone: "UTC", currencyCode: "USD", hasCalendars: true,
            subscriptions: [], vehicles: [vehicle], billSummary: base.billSummary, generatedAt: base.generatedAt
        )
        let now = try #require(formatter.date(from: "2026-12-07T21:30:00Z"))
        let planned = EvChargeNotificationPlanner.planNotifications(
            siteID: "site-1",
            forecast: forecast,
            now: now,
            deliveredCycleKeys: []
        )
        #expect(planned.isEmpty)
    }

    @Test("Formats notification currency and clock time using the user's locale")
    func formatsCurrencyAndTimeWithLocale() throws {
        let base = makeForecast(
            startAt: "2026-12-07T23:30:00Z",
            deadlineAt: "2026-12-08T08:00:00Z",
            savings: 12.34
        )
        let eurForecast = EvCalendarForecast(
            siteId: base.siteId, timeZone: "UTC", currencyCode: "EUR", hasCalendars: true,
            subscriptions: [], vehicles: base.vehicles, billSummary: base.billSummary, generatedAt: base.generatedAt
        )
        let now = try #require(formatter.date(from: "2026-12-07T18:00:00Z"))
        let german = Locale(identifier: "de_DE")
        let planned = EvChargeNotificationPlanner.planNotifications(
            siteID: "site-1",
            forecast: eurForecast,
            now: now,
            deliveredCycleKeys: [],
            locale: german
        )
        let req = try #require(planned.first)
        #expect(req.body.contains("23:30"))
        #expect(req.body.contains("12,34"))
    }

    @Test("Distinguishes two separate charging cycles on the same calendar date")
    func distinguishesSameDayChargingCycles() throws {
        let morningForecast = makeForecast(
            startAt: "2026-12-08T01:00:00Z",
            deadlineAt: "2026-12-08T08:00:00Z"
        )
        let afternoonForecast = makeForecast(
            startAt: "2026-12-08T13:00:00Z",
            deadlineAt: "2026-12-08T18:00:00Z"
        )
        let morningNow = try #require(formatter.date(from: "2026-12-07T20:00:00Z"))
        let morningReq = try #require(
            EvChargeNotificationPlanner.planNotifications(
                siteID: "site-1",
                forecast: morningForecast,
                now: morningNow,
                deliveredCycleKeys: []
            ).first
        )

        // Delivering the morning reminder must not suppress a separate afternoon cycle on the same date.
        let afternoonNow = try #require(formatter.date(from: "2026-12-08T10:00:00Z"))
        let afternoonPlanned = EvChargeNotificationPlanner.planNotifications(
            siteID: "site-1",
            forecast: afternoonForecast,
            now: afternoonNow,
            deliveredCycleKeys: [morningReq.cycleKey]
        )
        let afternoonReq = try #require(afternoonPlanned.first)
        #expect(afternoonReq.cycleKey != morningReq.cycleKey)
        #expect(afternoonReq.cycleKey == "site-1:car-1:2026-12-08T18:00")
        #expect(!afternoonReq.body.contains("tonight"))
        #expect(morningReq.body.contains("tomorrow at "))
    }

    @Test("Uses the rate period name when savings are below 25 cents")
    func usesPeriodNameWhenSavingsAreSmall() throws {
        let forecast = makeForecast(
            startAt: "2026-12-08T14:00:00Z",
            deadlineAt: "2026-12-08T20:00:00Z",
            savings: 0.10
        )
        let now = try #require(formatter.date(from: "2026-12-08T10:00:00Z"))
        let req = try #require(
            EvChargeNotificationPlanner.planNotifications(
                siteID: "site-1",
                forecast: forecast,
                now: now,
                deliveredCycleKeys: [],
                locale: Locale(identifier: "en_US")
            ).first
        )
        #expect(req.body.contains("to charge to 80% (Super Off-Peak)."))
        #expect(!req.body.contains("save about"))
    }
}
