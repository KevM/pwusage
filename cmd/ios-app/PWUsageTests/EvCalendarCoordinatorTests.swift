import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
private final class EvCalendarCoordinatorAPIStub: MobileDashboardDataAPI, EvCalendarAPI {
    struct ConfirmCall: Equatable {
        let siteID: String
        let vehicleJobID: String
        let socPct: Double
    }

    private let demo = DemoAPI()
    var forecast: EvCalendarForecast
    private(set) var confirmCalls: [ConfirmCall] = []
    private(set) var dismissCalls = 0
    private(set) var fetchCount = 0

    init(forecast: EvCalendarForecast) {
        self.forecast = forecast
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        try await demo.fetchLivePower(siteID: siteID)
    }

    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse {
        try await demo.refreshToday(siteID: siteID, request: request)
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        try await demo.fetchBill(siteID: siteID)
    }

    func fetchEvCalendarForecast(siteID _: String, syncIfStale _: Bool) async throws -> EvCalendarForecast {
        fetchCount += 1
        return forecast
    }

    func syncEvCalendar(siteID _: String, force _: Bool) async throws -> EvCalendarForecast {
        fetchCount += 1
        return forecast
    }

    func fetchEvCalendarTrips(siteID _: String) async throws -> EvCalendarTripsResponse {
        EvCalendarTripsResponse(trips: [], ignoredLocations: [], home: nil)
    }

    func fetchEvTransientMapStops(siteID _: String, date _: String?) async throws -> EvTransientMapStopsResponse {
        EvTransientMapStopsResponse(home: nil, stops: [])
    }

    func setEvTripExcluded(siteID _: String, tripID _: Int, excluded _: Bool) async throws -> EvTripMutationResponse {
        EvTripMutationResponse(trips: [], forecast: forecast)
    }

    func setEvTripChained(siteID _: String, tripID _: Int, chained _: Bool) async throws -> EvTripMutationResponse {
        EvTripMutationResponse(trips: [], forecast: forecast)
    }

    func ignoreEvTripLocation(
        siteID _: String,
        tripID _: Int,
        label _: String?
    ) async throws -> EvTripMutationResponse {
        EvTripMutationResponse(trips: [], forecast: forecast)
    }

    func addEvIgnoredLocation(
        siteID _: String,
        location _: String,
        label _: String?
    ) async throws -> EvTripMutationResponse {
        EvTripMutationResponse(trips: [], forecast: forecast)
    }

    func removeEvIgnoredLocation(siteID _: String, ignoredID _: Int) async throws -> EvTripMutationResponse {
        EvTripMutationResponse(trips: [], forecast: forecast)
    }

    func fetchEvCalendarSubscriptions(siteID _: String) async throws -> EvCalendarSubscriptionsResponse {
        EvCalendarSubscriptionsResponse(subscriptions: [], ignoredLocations: [])
    }

    func createEvCalendarSubscription(
        siteID _: String,
        url _: String,
        label _: String,
        taggedOnly _: Bool,
        maxRoundTripMiles _: Double
    ) async throws -> EvSubscriptionMutationResponse { fatalError("unused") }

    func updateEvCalendarSubscription(
        siteID _: String,
        subscriptionID _: String,
        label _: String,
        taggedOnly _: Bool,
        maxRoundTripMiles _: Double
    ) async throws -> EvSubscriptionMutationResponse { fatalError("unused") }

    func deleteEvCalendarSubscription(
        siteID _: String,
        subscriptionID _: String
    ) async throws -> [EvCalendarSubscription] {
        []
    }

    func confirmDetectedEvCharge(
        siteID: String,
        vehicleJobID: String,
        socPct: Double,
        chargeEndedAt _: String
    ) async throws -> EvCalendarForecast {
        confirmCalls.append(ConfirmCall(siteID: siteID, vehicleJobID: vehicleJobID, socPct: socPct))
        return EvCalendarForecast(
            siteId: forecast.siteId,
            timeZone: forecast.timeZone,
            currencyCode: forecast.currencyCode,
            hasCalendars: forecast.hasCalendars,
            subscriptions: forecast.subscriptions,
            detectedCharge: nil,
            vehicles: forecast.vehicles,
            billSummary: forecast.billSummary,
            generatedAt: forecast.generatedAt
        )
    }

    func dismissDetectedEvCharge(siteID _: String, chargeEndedAt _: String) async throws -> EvCalendarForecast {
        dismissCalls += 1
        return forecast
    }
}

@MainActor
@Suite("EV calendar coordinator integration")
struct EvCalendarCoordinatorTests {
    @Test("Loads EV calendar forecast on Smart Shift appearance and confirms detected charges")
    func loadsForecastAndConfirmsCharge() async throws {
        let prompt = EvDetectedChargePrompt(
            vehicleJobId: "car-1",
            vehicleName: "Model Y",
            addedWallKwh: 16.5,
            estimatedSocPct: 70,
            chargeEndedAt: "2026-12-07T08:00:00Z",
            candidates: [EvDetectedChargeCandidate(vehicleJobId: "car-1", vehicleName: "Model Y", estimatedSocPct: 70)]
        )
        let forecast = EvCalendarForecast(
            siteId: "site-1",
            timeZone: "UTC",
            currencyCode: "USD",
            hasCalendars: true,
            subscriptions: [],
            detectedCharge: prompt,
            vehicles: [],
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: true,
                totalPlannedWallKwh: 24,
                totalEstimatedCost: 2.1,
                totalExportCushionKwh: 4,
                totalGridKwh: 20,
                currencyCode: "USD"
            ),
            generatedAt: "2026-12-07T12:00:00Z"
        )
        let api = EvCalendarCoordinatorAPIStub(forecast: forecast)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.evChargeNotificationScheduler = nil

        await coordinator.loadTimingDetailAppeared()
        #expect(api.fetchCount == 1)
        #expect(coordinator.evCalendarForecast?.detectedCharge?.addedWallKwh == 16.5)

        await coordinator.confirmDetectedEvCharge(
            vehicleJobID: "car-1",
            socPct: 70,
            chargeEndedAt: "2026-12-07T08:00:00Z"
        )
        #expect(api.confirmCalls.count == 1)
        #expect(coordinator.evCalendarForecast?.detectedCharge == nil)

        // Switching site resets the previous site's forecast.
        coordinator.selectSite("site-2")
        #expect(coordinator.evCalendarForecast == nil)
    }
}
