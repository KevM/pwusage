import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// A mutable clock the coordinator reads, so a test can let a charge window end.
@MainActor
final class TestClock {
    var date: Date
    init(_ iso: String) { date = EvPlanFixtures.date(iso) }
}

/// Lets writes arrive and holds them until the test opens the gate.
actor WriteGate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private(set) var arrivals = 0

    func pass() async {
        arrivals += 1
        if isOpen { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func open() {
        isOpen = true
        waiters.forEach { $0.resume() }
        waiters = []
    }
}

struct HeldWriteTransport: SmartShiftJobsTransport {
    let inner: DemoAPI
    let gate: WriteGate

    func fetchJobs(siteID: String) async throws -> [SiteJob] {
        try await inner.fetchJobs(siteID: siteID)
    }

    func send(_ request: SiteJobRequest, siteID: String) async throws -> SiteJobsResult {
        await gate.pass()
        return try await inner.send(request, siteID: siteID)
    }
}

@MainActor
@Suite("A plan that has run out, and a launch that couldn't check the site")
struct EvForecastExpiryTests {
    let scope = EvPlanFixtures.scope
    let ended = "2026-12-10T10:00:00Z"
    static let car = LoadProfile(id: "car-1", name: "Car", kind: .car, energyKwh: 20, durationHours: 4)

    func forecast(chargeEndAt: String?, generatedAt: String) -> EvCalendarForecast {
        EvPlanFixtures.forecast(
            generatedAt: generatedAt, vehicles: [EvPlanFixtures.plan(jobID: "car-1", chargeEndAt: chargeEndAt)])
    }

    /// A forecast whose one car has a charge ending at `chargeEndAt`, made at `madeAt`.
    func made(_ chargeEndAt: String?, at madeAt: String = "2026-12-10T01:00:00Z") -> EvCalendarForecast {
        forecast(chargeEndAt: chargeEndAt, generatedAt: madeAt)
    }

    func makeCoordinator(
        _ api: EvCalendarCoordinatorAPIStub, clock: TestClock, store: EvPlanStore = EvPlanFixtures.makeStore()
    ) -> DashboardCoordinator {
        let result = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: "account", now: { clock.date }, timerInterval: nil)
        result.evChargeNotificationScheduler = nil
        result.evPlanStore = store
        result.restoreEvPlan()
        return result
    }

    func source(_ coordinator: DashboardCoordinator, _ clock: TestClock) -> SmartShiftAnswerSource {
        SmartShiftAnswerSource.resolve(
            job: Self.car, state: coordinator.evForecastState, now: clock.date,
            refreshFailed: coordinator.evForecastRefreshFailed)
    }

    // MARK: - A loaded plan expires

    @Test("A charge that ended is fetched again once, and the new plan replaces it")
    func endedChargeRefetchesOnce() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        #expect(source(coordinator, clock) != .waiting)
        await coordinator.refetchExpiredEvForecast()
        #expect(api.fetchCount == 1, "nothing has expired yet")

        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        #expect(source(coordinator, clock) == .waiting)
        let fresh = forecast(chargeEndAt: "2099-01-01T06:00:00Z", generatedAt: "2026-12-10T11:00:00Z")
        api.forecast = fresh
        await coordinator.refetchExpiredEvForecast()
        #expect(api.fetchCount == 2)
        #expect(coordinator.evForecastState == .loaded(fresh))
        #expect(!coordinator.evForecastRefreshFailed)
        await coordinator.refetchExpiredEvForecast()
        #expect(api.fetchCount == 2)
    }

    @Test("Yesterday's covered plan is fetched again on the first look of a new day, in the site's zone")
    func yesterdaysCoveredPlanRefetches() async throws {
        let clock = TestClock("2026-12-10T22:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil, at: "2026-12-10T21:00:00Z"))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        #expect(source(coordinator, clock) != .waiting)
        clock.date = EvPlanFixtures.date("2026-12-11T00:30:00Z")
        #expect(source(coordinator, clock) == .waiting)
        api.forecast = forecast(chargeEndAt: nil, generatedAt: "2026-12-11T00:30:00Z")
        await coordinator.refetchExpiredEvForecast()
        #expect(api.fetchCount == 2)
        #expect(source(coordinator, clock) != .waiting)
    }

    @Test("A new answer that is also expired is shown as the estimate and never asked for again")
    func stillExpiredStopsAsking() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        api.forecast = forecast(chargeEndAt: ended, generatedAt: "2026-12-10T10:59:00Z")
        await coordinator.refetchExpiredEvForecast()
        #expect(api.fetchCount == 2)
        #expect(coordinator.evForecastRefreshFailed)
        #expect(source(coordinator, clock) == .estimate)
        await coordinator.refetchExpiredEvForecast()
        await coordinator.refetchExpiredEvForecast()
        #expect(api.fetchCount == 2)
    }

    @Test("A failed refetch shows the estimate with the notice, and keeps the loaded forecast for the rest")
    func failedRefetchShowsTheEstimate() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let old = made(ended)
        let api = EvCalendarCoordinatorAPIStub(forecast: old)
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        api.failure = PWUsageAPIError.invalidResponse
        await coordinator.refetchExpiredEvForecast()
        #expect(coordinator.evForecastRefreshFailed)
        #expect(source(coordinator, clock) == .estimate)
        #expect(SmartShiftNotice.isOutOfDate(
            state: coordinator.evForecastState, refreshFailed: coordinator.evForecastRefreshFailed))
        // Notifications and Bill's planned-charge card read the loaded forecast, which expiry doesn't touch.
        #expect(coordinator.loadedEvForecast == old)
    }

    @Test("Nothing is fetched while no plan has run out, or after sign-out")
    func noRefetchWhenNothingExpiredOrSignedOut() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.refreshEvCalendarForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        coordinator.authenticationInvalidated()
        await coordinator.refetchExpiredEvForecast()
        #expect(api.fetchCount == 1)
        #expect(coordinator.evForecastState == .waiting(saved: nil))
    }

    // MARK: - Saving a car waits for the write

    private func makeJobsStore(gate: WriteGate) async throws -> LoadProfileStore {
        let suite = "EvForecastExpiryTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let store = LoadProfileStore(
            siteID: "site-1", transport: HeldWriteTransport(inner: DemoAPI(), gate: gate),
            cache: SiteJobsCache(userDefaults: defaults), picks: JobPickStore(userDefaults: defaults))
        await store.refresh()
        return store
    }

    @Test("The plan is fetched only after the car's write has been answered")
    func refreshWaitsForTheHeldWrite() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made("2099-01-01T06:00:00Z"))
        let coordinator = makeCoordinator(api, clock: clock)
        let gate = WriteGate()
        let store = try await makeJobsStore(gate: gate)
        try store.updateCarCharge(id: "car", current: 55, target: nil)
        let refresh = Task { await coordinator.refreshEvCalendarForecast(afterJobEditsIn: store, siteID: "site-1") }
        try await eventuallyAsync { await gate.arrivals == 1 }
        try await Task.sleep(for: .milliseconds(50))
        #expect(api.fetchCount == 0, "the plan must not be fetched while the write is still on its way")
        await gate.open()
        await refresh.value
        #expect(api.fetchCount == 1)
    }

    @Test("A home switched while the write was held is not fetched for")
    func refreshSkipsAHomeSwitchedAway() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        let gate = WriteGate()
        let store = try await makeJobsStore(gate: gate)
        try store.updateCarCharge(id: "car", current: 55, target: nil)
        let refresh = Task { await coordinator.refreshEvCalendarForecast(afterJobEditsIn: store, siteID: "site-1") }
        try await eventuallyAsync { await gate.arrivals == 1 }
        coordinator.selectSite("site-2")
        await gate.open()
        await refresh.value
        #expect(api.fetchCount == 0)
    }

    // MARK: - A launch whose site check failed

    @Test("A failed launch check marks the forecast failed, so the page shows the estimate and the notice")
    func failedLaunchCheckMarksFailure() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        #expect(!coordinator.refreshSettled)
        coordinator.launchSiteCheckFailed()
        #expect(coordinator.evForecastState == .failed(saved: nil))
        #expect(coordinator.evForecastRefreshFailed)
        #expect(coordinator.refreshSettled, "the estimate must not wait forever for observations that can't arrive")
        #expect(source(coordinator, clock) == .estimate)
        #expect(SmartShiftNotice.isOutOfDate(
            state: coordinator.evForecastState, refreshFailed: coordinator.evForecastRefreshFailed))
        #expect(api.fetchCount == 0)
    }

    @Test("A failed launch check keeps a saved plan that is still good")
    func failedLaunchCheckKeepsAGoodSavedPlan() throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let store = EvPlanFixtures.makeStore()
        let saved = EvPlanSnapshot(
            forecast: made("2099-01-01T06:00:00Z"),
            trips: [], savedAt: clock.date)
        try store.save(saved, for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: saved.forecast)
        let coordinator = makeCoordinator(api, clock: clock, store: store)
        coordinator.sessionVerified = false
        coordinator.launchSiteCheckFailed()
        #expect(coordinator.evForecastState == .failed(saved: saved))
        guard case .plan = source(coordinator, clock) else {
            Issue.record("expected the saved plan")
            return
        }
    }

    @Test("Nothing changes once the person has signed out")
    func failedLaunchCheckAfterSignOutChangesNothing() {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.authenticationInvalidated()
        coordinator.launchSiteCheckFailed()
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(!coordinator.evForecastRefreshFailed)
        #expect(!coordinator.refreshSettled)
    }

    @Test("When the site check finally passes, a failed forecast is fetched without the person asking")
    func recoveryAfterTheNetworkReturns() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        coordinator.launchSiteCheckFailed()
        coordinator.authenticationRestored()
        try await eventually { api.fetchCount == 1 }
        try await eventually { coordinator.evForecastState == .loaded(api.forecast) }
        #expect(!coordinator.evForecastRefreshFailed)
    }

    @Test("A page that opened before the site was verified fetches once it is")
    func pageOpenedBeforeVerificationFetchesAfter() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        await coordinator.loadTimingDetailAppeared()
        #expect(api.fetchCount == 0)
        coordinator.authenticationRestored()
        try await eventually { api.fetchCount == 1 }
    }

    @Test("Verifying the site fetches nothing for a home whose page was never opened")
    func verificationWithoutAPageFetchesNothing() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        coordinator.authenticationRestored()
        try await Task.sleep(for: .milliseconds(50))
        #expect(api.fetchCount == 0)
    }
}
