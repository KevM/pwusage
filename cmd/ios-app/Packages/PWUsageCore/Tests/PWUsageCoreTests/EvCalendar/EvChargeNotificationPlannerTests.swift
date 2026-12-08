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
        #expect(req.cycleKey == "site-1:car-1:2026-12-08")
        #expect(req.fireDate == formatter.date(from: "2026-12-07T21:00:00Z"))
        #expect(req.deepLinkURL.absoluteString == "pwusage://smart-shift?siteId=site-1&jobId=car-1")
        #expect(req.body.contains("31 kWh"))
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
}
