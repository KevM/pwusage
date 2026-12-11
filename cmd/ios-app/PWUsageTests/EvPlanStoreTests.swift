import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

enum EvPlanFixtures {
    static func date(_ iso: String) -> Date {
        guard let parsed = ISO8601DateFormatter().date(from: iso) else { preconditionFailure(iso) }
        return parsed
    }

    static let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-1")

    static func plan(jobID: String, chargeEndAt: String? = nil) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: jobID, vehicleName: "Car \(jobID)", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: 40, source: "manual", confidence: "anchored", recordedAt: "2026-12-10T01:00:00Z"
            ),
            status: chargeEndAt == nil ? "covered" : "charge_planned", total10DayWallKwh: 31, coveredDays: 10,
            dailyTotals: [EvDailyDrivingTotal(date: "2026-12-11", totalWallKwh: 18, tripCount: 1)],
            charge1: chargeEndAt.map {
                EvPlannedChargeSession(
                    startAt: "2026-12-10T05:00:00Z", endAt: $0, deadlineAt: $0, wallKwh: 28,
                    fromSocPct: 40, toSocPct: 80, periodName: "Super Off-Peak",
                    estimatedCost: 2.5, baselineCost: 5, estimatedSavings: 2.5,
                    usesExportCushion: false, exportCushionKwh: 0, gridKwh: 28, coveredThroughDate: "2026-12-19"
                )
            }
        )
    }

    static func forecast(
        siteID: String = "site-1", hasCalendars: Bool = true, generatedAt: String = "2026-12-10T01:00:00Z",
        vehicles: [EvVehicleChargePlan]? = nil, withDetectedCharge: Bool = false
    ) -> EvCalendarForecast {
        EvCalendarForecast(
            siteId: siteID, timeZone: "UTC", currencyCode: "USD", hasCalendars: hasCalendars,
            subscriptions: [],
            detectedCharge: withDetectedCharge ? EvDetectedChargePrompt(
                vehicleJobId: "car-1", vehicleName: "Car", addedWallKwh: 12,
                estimatedSocPct: 70, chargeEndedAt: "2026-12-10T01:00:00Z", candidates: []
            ) : nil,
            vehicles: vehicles ?? [plan(jobID: "car-1", chargeEndAt: "2099-01-01T06:00:00Z")],
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: true, totalPlannedWallKwh: 28, totalEstimatedCost: 2.5,
                totalExportCushionKwh: 0, totalGridKwh: 28, currencyCode: "USD"
            ),
            generatedAt: generatedAt
        )
    }

    static func trip(_ hash: String, job: String = "car-1") -> EvTripForecast {
        EvTripForecast(
            id: 1, subscriptionId: "sub-1", vehicleJobId: job, eventUidHash: hash,
            date: "2026-12-11", startAt: "2026-12-11T15:00:00Z", endAt: "2026-12-11T16:00:00Z",
            displayTitle: "Secret meeting \(hash)", distanceMiles: 12.5, estimatedWallKwh: 4.2,
            chainedFromPrevious: false, excluded: false, skipReason: nil
        )
    }

    static func makeStore() -> EvPlanStore {
        EvPlanStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    }
}

@Suite("Saved charging plan store")
struct EvPlanStoreTests {
    private let savedAt = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func roundTripsSnapshotForTheSameScopeOnly() throws {
        let store = EvPlanFixtures.makeStore()
        let snapshot = EvPlanSnapshot(
            forecast: EvPlanFixtures.forecast(), trips: [EvSavedTrip(EvPlanFixtures.trip("a"))], savedAt: savedAt
        )
        try store.save(snapshot, for: EvPlanFixtures.scope)
        #expect(store.snapshot(for: EvPlanFixtures.scope) == snapshot)
        #expect(store.snapshot(for: SolarForecastSiteScope(accountScopeID: "other", siteID: "site-1")) == nil)
        #expect(store.snapshot(for: SolarForecastSiteScope(accountScopeID: "account", siteID: "site-2")) == nil)
    }

    @Test func fileHoldsNoDistancesKwhOrCoordinatesPerTripAndNoDetectedCharge() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = EvPlanStore(directory: directory)
        let snapshot = EvPlanSnapshot(
            forecast: EvPlanFixtures.forecast(withDetectedCharge: true),
            trips: [EvSavedTrip(EvPlanFixtures.trip("a"))], savedAt: savedAt
        )
        try store.save(snapshot, for: EvPlanFixtures.scope)
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        let text = try String(contentsOf: #require(files.first), encoding: .utf8)
        for forbidden in ["distanceMiles", "estimatedWallKwh", "latitude", "lat\"", "detectedCharge\":{"] {
            #expect(!text.contains(forbidden), "\(forbidden)")
        }
        #expect(store.snapshot(for: EvPlanFixtures.scope)?.forecast.detectedCharge == nil)
    }

    @Test func fileIsExcludedFromBackup() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = EvPlanStore(directory: directory)
        try store.save(
            EvPlanSnapshot(forecast: EvPlanFixtures.forecast(), trips: [], savedAt: savedAt), for: EvPlanFixtures.scope
        )
        #expect(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    }

    @Test func removeAndRemoveAllDeleteSavedPlans() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = EvPlanStore(directory: directory)
        let snapshot = EvPlanSnapshot(forecast: EvPlanFixtures.forecast(), trips: [], savedAt: savedAt)
        try store.save(snapshot, for: EvPlanFixtures.scope)
        try store.remove(for: EvPlanFixtures.scope)
        #expect(store.snapshot(for: EvPlanFixtures.scope) == nil)
        try store.save(snapshot, for: EvPlanFixtures.scope)
        try store.removeAll()
        #expect(!FileManager.default.fileExists(atPath: directory.path))
        try store.removeAll()
    }

    @MainActor @Test func sessionCleanupRemovesTheDirectory() async throws {
        let store = EvPlanFixtures.makeStore()
        try store.save(
            EvPlanSnapshot(forecast: EvPlanFixtures.forecast(), trips: [], savedAt: savedAt), for: EvPlanFixtures.scope
        )
        let cleanup = SolarSessionCleanup(evPlanStore: store)
        try await cleanup.signOut()
        #expect(store.snapshot(for: EvPlanFixtures.scope) == nil)
    }
}
