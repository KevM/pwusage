import Foundation
@testable import PWUsage
import PWUsageCore
import Testing
import UserNotifications

@MainActor
private final class SpyNotificationCenter: EvChargeNotificationCenter {
    var status: UNAuthorizationStatus = .authorized
    var pendingIDs: [String] = []
    private(set) var addedRequests: [UNNotificationRequest] = []
    private(set) var removedIDs: [String] = []
    private(set) var requestAuthorizationCount = 0

    func authorizationStatus() async -> UNAuthorizationStatus { status }

    func requestAuthorization() async throws -> Bool {
        requestAuthorizationCount += 1
        status = .authorized
        return true
    }

    func pendingNotificationIdentifiers() async -> [String] { pendingIDs }

    func addNotificationRequest(_ request: UNNotificationRequest) async throws {
        addedRequests.append(request)
        if !pendingIDs.contains(request.identifier) { pendingIDs.append(request.identifier) }
    }

    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        removedIDs.append(contentsOf: identifiers)
        pendingIDs.removeAll { identifiers.contains($0) }
    }
}

@MainActor
@Suite("EV charge notification scheduler")
struct EvChargeNotificationSchedulerTests {
    private func makeForecast(hasCalendars: Bool = true) -> EvCalendarForecast {
        let charge1 = EvPlannedChargeSession(
            startAt: "2026-12-07T23:30:00Z", endAt: "2026-12-08T04:00:00Z", deadlineAt: "2026-12-08T08:00:00Z",
            wallKwh: 26, fromSocPct: 45, toSocPct: 80, periodName: "Off-Peak",
            estimatedCost: 2.34, baselineCost: 6.50, estimatedSavings: 4.16,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 26, coveredThroughDate: "2026-12-10"
        )
        let vehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: 45, source: "manual", confidence: "anchored", recordedAt: "2026-12-07T12:00:00Z"
            ),
            status: "charge_planned", total10DayWallKwh: 30, coveredDays: 10,
            dailyTotals: [EvDailyDrivingTotal(date: "2026-12-08", totalWallKwh: 18, tripCount: 1)],
            charge1: charge1
        )
        return EvCalendarForecast(
            siteId: "site-1", timeZone: "UTC", currencyCode: "USD", hasCalendars: hasCalendars,
            subscriptions: [], vehicles: [vehicle],
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: true, totalPlannedWallKwh: 26, totalEstimatedCost: 2.34,
                totalExportCushionKwh: 0, totalGridKwh: 26, currencyCode: "USD"
            ),
            generatedAt: "2026-12-07T12:00:00Z"
        )
    }

    @Test("Schedules local notification with deep link and deduplicates same cycle")
    func schedulesOnceAndAttachesDeepLink() async throws {
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let center = SpyNotificationCenter()
        center.pendingIDs = ["ev-charge-site-1-stale-car"]
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        let now = try #require(ISO8601DateFormatter().date(from: "2026-12-07T18:00:00Z"))
        let forecast = makeForecast()

        let status = await scheduler.sync(siteID: "site-1", forecast: forecast, now: now)
        #expect(status == .authorized)
        #expect(center.removedIDs == ["ev-charge-site-1-stale-car"])
        let req = try #require(center.addedRequests.first)
        #expect(req.content.userInfo["deepLink"] as? String == "pwusage://smart-shift?siteId=site-1&jobId=car-1")

        // Second sync before the notification fires preserves the pending notification without adding a duplicate.
        _ = await scheduler.sync(siteID: "site-1", forecast: forecast, now: now)
        #expect(center.addedRequests.count == 1)
        #expect(center.pendingIDs == ["ev-charge-site-1-car-1"])
        #expect(center.removedIDs == ["ev-charge-site-1-stale-car"])

        // When the charging window moves while still pending, replace the pending notification.
        let movedCharge = EvPlannedChargeSession(
            startAt: "2026-12-07T20:30:00Z", endAt: "2026-12-08T01:00:00Z", deadlineAt: "2026-12-08T08:00:00Z",
            wallKwh: 26, fromSocPct: 45, toSocPct: 80, periodName: "Off-Peak",
            estimatedCost: 2.10, baselineCost: 6.50, estimatedSavings: 4.40,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 26, coveredThroughDate: "2026-12-10"
        )
        let movedVehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: forecast.vehicles[0].estimatedSoc,
            status: "planned", total10DayWallKwh: 30, coveredDays: 10,
            dailyTotals: forecast.vehicles[0].dailyTotals,
            charge1: movedCharge
        )
        let movedForecast = EvCalendarForecast(
            siteId: forecast.siteId, timeZone: forecast.timeZone, currencyCode: forecast.currencyCode,
            hasCalendars: true, subscriptions: [], vehicles: [movedVehicle],
            billSummary: forecast.billSummary, generatedAt: forecast.generatedAt
        )
        _ = await scheduler.sync(siteID: "site-1", forecast: movedForecast, now: now)
        #expect(center.addedRequests.count == 2)
        #expect(center.pendingIDs == ["ev-charge-site-1-car-1"])

        // Once delivered (no longer pending), a subsequent sync does not reschedule the same cycle.
        center.pendingIDs.removeAll()
        _ = await scheduler.sync(siteID: "site-1", forecast: movedForecast, now: now)
        #expect(center.addedRequests.count == 2)
        #expect(center.pendingIDs.isEmpty)
    }

    @Test("Clears pending site notifications when authorization is denied")
    func clearsPendingWhenDenied() async throws {
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let center = SpyNotificationCenter()
        center.status = .denied
        center.pendingIDs = ["ev-charge-site-1-car-1"]
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        let now = try #require(ISO8601DateFormatter().date(from: "2026-12-07T18:00:00Z"))

        let status = await scheduler.sync(siteID: "site-1", forecast: makeForecast(), now: now)
        #expect(status == .denied)
        #expect(center.removedIDs == ["ev-charge-site-1-car-1"])
        #expect(center.addedRequests.isEmpty)
    }

    @Test("Reschedules reminder when a cancelled charge becomes needed again")
    func reschedulesAfterExplicitCancellation() async throws {
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let center = SpyNotificationCenter()
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        let now = try #require(ISO8601DateFormatter().date(from: "2026-12-07T18:00:00Z"))
        let planned = makeForecast()

        _ = await scheduler.sync(siteID: "site-1", forecast: planned, now: now)
        #expect(center.addedRequests.count == 1)
        #expect(center.pendingIDs == ["ev-charge-site-1-car-1"])

        // Forecast temporarily stops requiring a charge (e.g. tagged-only filter toggled on).
        let noChargeVehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: planned.vehicles[0].estimatedSoc,
            status: "no_charge_needed", total10DayWallKwh: 0, coveredDays: 10,
            dailyTotals: [], charge1: nil
        )
        let noChargeForecast = EvCalendarForecast(
            siteId: planned.siteId, timeZone: planned.timeZone, currencyCode: planned.currencyCode,
            hasCalendars: true, subscriptions: [], vehicles: [noChargeVehicle],
            billSummary: planned.billSummary, generatedAt: planned.generatedAt
        )
        _ = await scheduler.sync(siteID: "site-1", forecast: noChargeForecast, now: now)
        #expect(center.removedIDs == ["ev-charge-site-1-car-1"])
        #expect(center.pendingIDs.isEmpty)

        // Same deadline becomes needed again: cancelled reminder never fired, so it must reschedule.
        _ = await scheduler.sync(siteID: "site-1", forecast: planned, now: now)
        #expect(center.addedRequests.count == 2)
        #expect(center.pendingIDs == ["ev-charge-site-1-car-1"])
    }
}
