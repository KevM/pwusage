import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
final class EvCalendarCoordinatorAPIStub: MobileDashboardDataAPI, EvCalendarAPI {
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
    var failure: (any Error)?
    var holdForecast = false
    private var pendingForecast: CheckedContinuation<Void, Never>?
    var trips: [EvTripForecast] = []
    private(set) var tripsFetchCount = 0
    var holdTrips = false
    var tripsFailure: (any Error)?
    private var pendingTrips: [CheckedContinuation<Void, Never>] = []
    var mapStops = EvTransientMapStopsResponse(home: nil, stops: [])
    private(set) var mapStopsFetchCount = 0
    var holdMapStops = false
    var mapStopsFailure: (any Error)?
    private var pendingMapStops: [CheckedContinuation<Void, Never>] = []
    var mapStopsArePending: Bool { !pendingMapStops.isEmpty }

    func releaseMapStops() {
        let all = pendingMapStops
        pendingMapStops = []
        all.forEach { $0.resume() }
    }

    var forecastIsPending: Bool { pendingForecast != nil }
    var tripsArePending: Bool { !pendingTrips.isEmpty }
    var pendingTripsCount: Int { pendingTrips.count }

    func releaseForecast() {
        pendingForecast?.resume()
        pendingForecast = nil
    }

    func releaseTrips() {
        let all = pendingTrips
        pendingTrips = []
        all.forEach { $0.resume() }
    }

    /// Releases one held trips request, so tests can land answers out of order.
    func releaseTrips(at index: Int) {
        pendingTrips.remove(at: index).resume()
    }

    private func answerForecast() async throws -> EvCalendarForecast {
        fetchCount += 1
        let answer = forecast
        if holdForecast { await withCheckedContinuation { pendingForecast = $0 } }
        if let failure { throw failure }
        return answer
    }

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
        try await answerForecast()
    }

    func syncEvCalendar(siteID _: String, force _: Bool) async throws -> EvCalendarForecast {
        try await answerForecast()
    }

    func fetchEvCalendarTrips(siteID _: String) async throws -> EvCalendarTripsResponse {
        tripsFetchCount += 1
        let answer = trips
        if holdTrips { await withCheckedContinuation { pendingTrips.append($0) } }
        if let tripsFailure { throw tripsFailure }
        return EvCalendarTripsResponse(trips: answer, ignoredLocations: [], home: nil)
    }

    func fetchEvTransientMapStops(siteID _: String, date _: String?) async throws -> EvTransientMapStopsResponse {
        mapStopsFetchCount += 1
        let answer = mapStops
        if holdMapStops { await withCheckedContinuation { pendingMapStops.append($0) } }
        if let mapStopsFailure { throw mapStopsFailure }
        return answer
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
        if let failure { throw failure }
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
        if let failure { throw failure }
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
