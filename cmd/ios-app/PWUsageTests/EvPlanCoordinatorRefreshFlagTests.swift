import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// The "plan may be out of date" flag, kept apart so the main suite stays within the length limits.
extension EvPlanCoordinatorTests {
    @Test("The out-of-date flag clears on sign-out and on a home switch")
    func refreshFailureFlagClears() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.failure = PWUsageAPIError.invalidResponse

        let signedOut = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await signedOut.refreshEvCalendarForecast()
        #expect(signedOut.evForecastRefreshFailed)
        signedOut.authenticationInvalidated()
        #expect(!signedOut.evForecastRefreshFailed)

        let switched = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await switched.refreshEvCalendarForecast()
        #expect(switched.evForecastRefreshFailed)
        switched.selectSite("site-2")
        #expect(!switched.evForecastRefreshFailed)
    }

    @Test("A failed charge confirm or dismiss does not mark the plan out of date")
    func chargeFailuresLeaveTheFlagAlone() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(withDetectedCharge: true))
        let coordinator = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await coordinator.refreshEvCalendarForecast()
        api.failure = PWUsageAPIError.invalidResponse
        let confirmed = await coordinator.confirmDetectedEvCharge(
            vehicleJobID: "car-1", socPct: 70, chargeEndedAt: "2026-12-10T01:00:00Z"
        )
        #expect(confirmed == false)
        #expect(coordinator.evCalendarError != nil)
        #expect(!coordinator.evForecastRefreshFailed)
        await coordinator.dismissDetectedEvCharge(chargeEndedAt: "2026-12-10T01:00:00Z")
        #expect(!coordinator.evForecastRefreshFailed)
        #expect(api.dismissCalls == 1)
    }
}
