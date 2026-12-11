import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvForecastExpiryTests {
    // MARK: - Offline, the whole page answers

    typealias Menu = SmartShiftTitleMenuTests
    static let pump = LoadProfile(id: "pump", name: "Pool pump", kind: .custom, energyKwh: 14, durationHours: 5.9)

    /// What the page shows for `job` with the coordinator's own forecast state, the way the view builds it.
    func pageContent(_ job: LoadProfile, _ coordinator: DashboardCoordinator, now: Date) -> SmartShiftPageContent {
        let availability = LoadTimingForecastPresentation.forecastAvailability(
            .init(state: coordinator.solarForecastState, connection: coordinator.forecastConnectionForConsumers,
                  cause: coordinator.solarForecastUnavailableCause, reason: coordinator.solarForecastUnavailableReason,
                  forecastFetchedAt: coordinator.publishedForecastFetchedAt, now: now),
            usesAutomaticForecast: coordinator.usesAutomaticSolarForecast,
            automaticStatus: coordinator.solarLayoutStatus)
        let priced = Menu.pricing(state: coordinator.evForecastState, forecast: availability, now: now).price(job)
        return SmartShiftPageContent.resolve(
            priced, refreshSettled: coordinator.refreshSettled, billUnavailable: false)
    }

    @Test("Offline at launch, a car and any other job show their estimate, not gray blocks")
    func offlineLaunchPagesAnswer() {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        #expect(pageContent(Self.car, coordinator, now: clock.date) == .loading)
        #expect(pageContent(Self.pump, coordinator, now: clock.date) == .loading)
        coordinator.launchSiteCheckFailed()
        for job in [Self.car, Self.pump] {
            guard case .answer = pageContent(job, coordinator, now: clock.date) else {
                Issue.record("expected an answer for \(job.name)")
                return
            }
        }
    }

    @Test("When the site check passes, the solar forecast is looked up again")
    func solarCheckRecovers() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        coordinator.launchSiteCheckFailed()
        #expect(coordinator.solarForecastConnection == .notConnected)
        coordinator.authenticationRestored()
        #expect(coordinator.solarForecastConnection == .checking, "looked up again, not left as failed")
        try await eventually { !coordinator.forecastOperationPending && api.fetchCount == 1 }
    }

    @Test("Switching homes while the launch check is failing leaves the new home failed, not waiting")
    func homeSwitchWhileOffline() {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        coordinator.launchSiteCheckFailed()
        coordinator.selectSite("site-2")
        #expect(coordinator.evForecastState == .failed(saved: nil))
        #expect(coordinator.evForecastRefreshFailed)
        #expect(coordinator.refreshSettled)
        #expect(coordinator.solarForecastConnection == .notConnected)
    }

    // MARK: - A fetch that was cancelled is not a handled one

    @Test("A refetch that was cancelled does not count, so the next one asks again")
    func cancelledRefetchIsNotHandled() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        api.holdForecast = true
        let first = Task { await coordinator.refetchExpiredEvForecast() }
        try await eventually { api.forecastIsPending }
        first.cancel()
        api.releaseForecast()
        await first.value
        #expect(coordinator.evHandledExpiry == nil)
        api.holdForecast = false
        api.forecast = made("2099-01-01T06:00:00Z", at: "2026-12-10T11:00:00Z")
        await coordinator.refetchExpiredEvForecast()
        #expect(api.fetchCount == 3)
        #expect(coordinator.evForecastState == .loaded(api.forecast))
    }

    // MARK: - Trips known

    @Test("Trips count as known only once they have landed for the forecast on screen")
    func tripsKnownOnlyAfterTheyLand() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made("2099-01-01T06:00:00Z"))
        api.trips = [EvPlanFixtures.trip("a")]
        let coordinator = makeCoordinator(api, clock: clock)
        #expect(!coordinator.evTripsAreKnown)
        await coordinator.refreshEvCalendarForecast()
        #expect(!coordinator.evTripsAreKnown, "the forecast is here but its trips are not")
        api.holdTrips = true
        let fetch = Task { await coordinator.refreshEvTripsIfNeeded(force: false) }
        try await eventually { api.tripsArePending }
        #expect(!coordinator.evTripsAreKnown)
        api.releaseTrips()
        await fetch.value
        #expect(coordinator.evTripsAreKnown)
        api.forecast = made("2099-01-01T06:00:00Z", at: "2026-12-10T02:30:00Z")
        await coordinator.refreshEvCalendarForecast(bypassCooldown: true)
        #expect(!coordinator.evTripsAreKnown, "a new forecast needs its trips again")
    }

    @Test("A failed trips request leaves them unknown")
    func failedTripsStayUnknown() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made("2099-01-01T06:00:00Z"))
        api.tripsFailure = PWUsageAPIError.invalidResponse
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(!coordinator.evTripsAreKnown)
    }

    // MARK: - Offline with no saved bill

    func route(_ coordinator: DashboardCoordinator) -> SmartShiftScreenRoute {
        SmartShiftScreenRoute.resolve(
            jobsUnavailable: false, jobsLoading: false, hasJob: true,
            hasPass: coordinator.bill.response != nil, billUnavailable: coordinator.bill.isUnavailable)
    }

    @Test("Offline with no saved bill, the screen shows the no-response page, not gray blocks")
    func offlineWithoutABillShowsTheNoResponsePage() {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let coordinator = makeCoordinator(EvCalendarCoordinatorAPIStub(forecast: made(nil)), clock: clock)
        coordinator.sessionVerified = false
        #expect(route(coordinator) == .loading)
        coordinator.launchSiteCheckFailed()
        #expect(route(coordinator) == .noResponse)
        coordinator.authenticationRestored()
        #expect(!coordinator.bill.isUnavailable, "recovery clears it, so the page loads again")
        #expect(route(coordinator) == .loading)
    }

    @Test("A home switched to while offline has no bill either, and shows the no-response page")
    func switchedHomeOfflineShowsTheNoResponsePage() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let coordinator = makeCoordinator(EvCalendarCoordinatorAPIStub(forecast: made(nil)), clock: clock)
        coordinator.bill.response = try await DemoAPI().fetchBill(siteID: "site-1")
        coordinator.sessionVerified = false
        coordinator.launchSiteCheckFailed()
        #expect(!coordinator.bill.isUnavailable, "a saved bill is still shown")
        coordinator.selectSite("site-2")
        #expect(coordinator.bill.response == nil)
        #expect(route(coordinator) == .noResponse)
    }

    // MARK: - Still expired and already asked

    @Test("A later refresh that is also expired counts as failed, so the car shows the estimate")
    func laterExpiredRefreshIsFailed() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        await coordinator.refetchExpiredEvForecast()
        #expect(source(coordinator, clock) == .estimate)
        await coordinator.refreshEvCalendarForecast(bypassCooldown: true)
        #expect(coordinator.evForecastRefreshFailed)
        #expect(source(coordinator, clock) == .estimate, "not waiting with nothing in flight")
    }

    @Test("A first expired answer is not failed yet: the one refetch is still to come")
    func firstExpiredAnswerWaitsForItsRefetch() async throws {
        let clock = TestClock("2026-12-10T11:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        #expect(!coordinator.evForecastRefreshFailed)
    }
}
