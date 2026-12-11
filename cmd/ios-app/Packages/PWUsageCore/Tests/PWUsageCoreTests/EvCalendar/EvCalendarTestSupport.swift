import Foundation
@testable import PWUsageCore

enum EvFixtures {
    static func date(_ iso: String) -> Date {
        guard let parsed = EvChargeNotificationPlanner.parseISO(iso) else { preconditionFailure("bad date \(iso)") }
        return parsed
    }

    static func charge(endAt: String) -> EvPlannedChargeSession {
        EvPlannedChargeSession(
            startAt: "2026-12-10T05:00:00Z", endAt: endAt, deadlineAt: endAt, wallKwh: 28,
            fromSocPct: 40, toSocPct: 80, periodName: "Super Off-Peak",
            estimatedCost: 2.5, baselineCost: 5, estimatedSavings: 2.5,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 28, coveredThroughDate: "2026-12-19"
        )
    }

    static func plan(
        jobID: String, status: String = "charge_planned", chargeEndAt: String? = nil
    ) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: jobID, vehicleName: "Car \(jobID)", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: 40, source: "manual", confidence: "anchored", recordedAt: "2026-12-10T01:00:00Z"
            ),
            status: status, total10DayWallKwh: 31, coveredDays: 10,
            dailyTotals: [EvDailyDrivingTotal(date: "2026-12-11", totalWallKwh: 18, tripCount: 1)],
            charge1: chargeEndAt.map { charge(endAt: $0) }
        )
    }

    static func forecast(
        hasCalendars: Bool = true, timeZone: String = "UTC",
        vehicles: [EvVehicleChargePlan], withDetectedCharge: Bool = false,
        generatedAt: String = "2026-12-10T01:00:00Z"
    ) -> EvCalendarForecast {
        EvCalendarForecast(
            siteId: "site-1", timeZone: timeZone, currencyCode: "USD", hasCalendars: hasCalendars,
            subscriptions: [EvCalendarSubscription(
                id: "sub-1", siteId: "site-1", label: "Family", urlHost: "cal.example.com",
                taggedOnly: false, maxRoundTripMiles: 40
            )],
            detectedCharge: withDetectedCharge ? EvDetectedChargePrompt(
                vehicleJobId: vehicles.first?.vehicleJobId ?? "x", vehicleName: "Car", addedWallKwh: 12,
                estimatedSocPct: 70, chargeEndedAt: "2026-12-10T01:00:00Z", candidates: []
            ) : nil,
            vehicles: vehicles,
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: true, totalPlannedWallKwh: 28, totalEstimatedCost: 2.5,
                totalExportCushionKwh: 0, totalGridKwh: 28, currencyCode: "USD"
            ),
            generatedAt: generatedAt
        )
    }

    static func car(_ id: String) -> LoadProfile {
        LoadProfile(id: id, name: "Car \(id)", kind: .car, energyKwh: 20, durationHours: 4)
    }

    static func trip(
        _ hash: String, job: String = "car-1", start: String, end: String,
        excluded: Bool = false, skip: String? = nil, chained: Bool = false
    ) -> EvTripForecast {
        EvTripForecast(
            id: 1, subscriptionId: "sub-1", vehicleJobId: job, eventUidHash: hash,
            date: String(start.prefix(10)), startAt: start, endAt: end, displayTitle: "Trip \(hash)",
            distanceMiles: 12.5, estimatedWallKwh: 4.2, chainedFromPrevious: chained,
            excluded: excluded, skipReason: skip
        )
    }
}
