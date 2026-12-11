import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Saved charging plan in the coordinator")
struct EvPlanCoordinatorTests {
    private let scope = EvPlanFixtures.scope
    private var launch: Date { EvPlanFixtures.date("2026-12-10T02:00:00Z") }

    private func makeCoordinator(
        _ api: any MobileDashboardDataAPI, store: EvPlanStore, account: String? = "account"
    ) -> DashboardCoordinator {
        let result = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: account, now: { launch }, timerInterval: nil
        )
        result.evChargeNotificationScheduler = nil
        result.evPlanStore = store
        result.restoreEvPlan()
        return result
    }

    private func savedSnapshot(
        _ forecast: EvCalendarForecast = EvPlanFixtures.forecast(), trips: [EvTripForecast] = []
    ) -> EvPlanSnapshot {
        EvPlanSnapshot(forecast: forecast, trips: trips.map(EvSavedTrip.init), savedAt: launch)
    }

    @Test("A coordinator built with an EV calendar API starts waiting, never unsupported")
    func calendarAPIIsKnownBeforeTheFirstRender() {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: "account", now: { launch }, timerInterval: nil)
        guard case .waiting = coordinator.evForecastState else {
            Issue.record("expected .waiting, got \(coordinator.evForecastState)")
            return
        }
    }

    @Test("Only a failed forecast refresh marks a loaded plan out of date")
    func refreshFailureFlagIsSeparateFromChargeErrors() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await coordinator.refreshEvCalendarForecast()
        #expect(!coordinator.evForecastRefreshFailed)
        api.failure = PWUsageAPIError.invalidResponse
        await coordinator.refreshEvCalendarForecast(bypassCooldown: true)
        #expect(coordinator.evForecastRefreshFailed)
        api.failure = nil
        await coordinator.refreshEvCalendarForecast(bypassCooldown: true)
        #expect(!coordinator.evForecastRefreshFailed)
    }

    @Test("A saved plan is published before any request returns")
    func savedPlanIsPublishedAtOnce() async throws {
        let store = EvPlanFixtures.makeStore()
        let saved = savedSnapshot(trips: [EvPlanFixtures.trip("a")])
        try store.save(saved, for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:00:00Z"))
        api.holdForecast = true
        let coordinator = makeCoordinator(api, store: store)
        #expect(coordinator.evForecastState == .waiting(saved: saved))
        #expect(coordinator.evTrips == saved.trips)
        #expect(coordinator.evCalendarForecast == saved.forecast)

        let refresh = Task { await coordinator.refreshEvCalendarForecast() }
        try await eventually { api.forecastIsPending }
        #expect(coordinator.evForecastState == .waiting(saved: saved))
        api.releaseForecast()
        await refresh.value
        #expect(coordinator.evForecastState == .loaded(api.forecast))
    }

    @Test("A saved plan belongs to one account and home")
    func savedPlanIsScoped() throws {
        let store = EvPlanFixtures.makeStore()
        try store.save(savedSnapshot(), for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        #expect(makeCoordinator(api, store: store, account: "other").evForecastState == .waiting(saved: nil))
        #expect(makeCoordinator(api, store: store, account: nil).evForecastState == .waiting(saved: nil))
        let coordinator = makeCoordinator(api, store: store)
        coordinator.selectSite("site-2")
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(coordinator.evTrips.isEmpty)
        coordinator.selectSite("site-1")
        #expect(coordinator.evForecastState == .waiting(saved: savedSnapshot()))
    }

    @Test("A request failure keeps the saved plan as .failed(saved:)")
    func failureKeepsSavedPlan() async throws {
        let store = EvPlanFixtures.makeStore()
        let saved = savedSnapshot()
        try store.save(saved, for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.failure = PWUsageAPIError.invalidResponse
        let coordinator = makeCoordinator(api, store: store)
        await coordinator.refreshEvCalendarForecast()
        #expect(coordinator.evForecastState == .failed(saved: saved))
        #expect(coordinator.evCalendarError != nil)
        #expect(store.snapshot(for: scope) == saved)

        let empty = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await empty.refreshEvCalendarForecast()
        #expect(empty.evForecastState == .failed(saved: nil))
    }

    @Test("A success saves, without the detected-charge prompt, and a prompt still shows while loaded")
    func successSaves() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(withDetectedCharge: true))
        let coordinator = makeCoordinator(api, store: store)
        await coordinator.refreshEvCalendarForecast()
        #expect(coordinator.evCalendarForecast?.detectedCharge != nil)
        let saved = try #require(store.snapshot(for: scope))
        #expect(saved.forecast.detectedCharge == nil)
        #expect(saved.forecast.vehicles == api.forecast.vehicles)
        #expect(saved.savedAt == launch)
        #expect(makeCoordinator(api, store: store).evCalendarForecast?.detectedCharge == nil)
    }

    @Test("A result with no calendars replaces the saved trips with none")
    func noCalendarsClearsSavedTrips() async throws {
        let store = EvPlanFixtures.makeStore()
        try store.save(savedSnapshot(trips: [EvPlanFixtures.trip("a")]), for: scope)
        let api = EvCalendarCoordinatorAPIStub(
            forecast: EvPlanFixtures.forecast(hasCalendars: false, vehicles: [])
        )
        let coordinator = makeCoordinator(api, store: store)
        #expect(!coordinator.evTrips.isEmpty)
        await coordinator.refreshEvCalendarForecast()
        #expect(coordinator.evTrips.isEmpty)
        let saved = try #require(store.snapshot(for: scope))
        #expect(saved.trips.isEmpty)
        #expect(!saved.forecast.hasCalendars)
    }

    @Test("Only a loaded forecast feeds notifications and the charge prompt")
    func notificationsNeedALoadedForecast() async throws {
        let store = EvPlanFixtures.makeStore()
        try store.save(savedSnapshot(), for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        #expect(coordinator.loadedEvForecast == nil)
        #expect(coordinator.evCalendarForecast != nil)
        api.failure = PWUsageAPIError.invalidResponse
        await coordinator.refreshEvCalendarForecast()
        #expect(coordinator.loadedEvForecast == nil)
    }

    @Test("A forecast that lands after sign-out is neither published nor saved")
    func lateForecastAfterSignOut() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdForecast = true
        let coordinator = makeCoordinator(api, store: store)
        let refresh = Task { await coordinator.refreshEvCalendarForecast() }
        try await eventually { api.forecastIsPending }
        coordinator.authenticationInvalidated()
        api.releaseForecast()
        await refresh.value
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(coordinator.evCalendarForecast == nil)
        #expect(store.snapshot(for: scope) == nil)
    }

    @Test("A forecast that lands after a home switch is neither published nor saved")
    func lateForecastAfterHomeSwitch() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdForecast = true
        let coordinator = makeCoordinator(api, store: store)
        let refresh = Task { await coordinator.refreshEvCalendarForecast() }
        try await eventually { api.forecastIsPending }
        coordinator.selectSite("site-2")
        api.releaseForecast()
        await refresh.value
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
        #expect(store.snapshot(for: SolarForecastSiteScope(accountScopeID: "account", siteID: "site-2")) == nil)
    }

    @Test("A failure that lands after a home switch does not replace the new home's state")
    func lateFailureAfterHomeSwitch() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdForecast = true
        api.failure = PWUsageAPIError.invalidResponse
        let coordinator = makeCoordinator(api, store: store)
        let refresh = Task { await coordinator.refreshEvCalendarForecast() }
        try await eventually { api.forecastIsPending }
        coordinator.selectSite("site-2")
        api.releaseForecast()
        await refresh.value
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(coordinator.evCalendarError == nil)
    }

    @Test("Trips that land after sign-out or a home switch are neither published nor saved")
    func lateTripsAreDropped() async throws {
        for signOut in [true, false] {
            let store = EvPlanFixtures.makeStore()
            let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
            api.trips = [EvPlanFixtures.trip("a")]
            let coordinator = makeCoordinator(api, store: store)
            await coordinator.refreshEvCalendarForecast()
            let before = try #require(store.snapshot(for: scope))
            api.holdTrips = true
            let refresh = Task { await coordinator.refreshEvTripsIfNeeded(force: false) }
            try await eventually { api.tripsArePending }
            if signOut { coordinator.authenticationInvalidated() } else { coordinator.selectSite("site-2") }
            api.releaseTrips()
            await refresh.value
            #expect(coordinator.evTrips.isEmpty)
            #expect(store.snapshot(for: scope) == before)
        }
    }

    @Test("An API that is not an EvCalendarAPI is unsupported and writes nothing")
    func unsupportedWritesNothing() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: DemoAPI(), accountScopeID: "account", timerInterval: nil
        )
        coordinator.evPlanStore = EvPlanStore(directory: directory)
        coordinator.restoreEvPlan()
        #expect(coordinator.evForecastState == .unsupported)
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: true)
        #expect(coordinator.evForecastState == .unsupported)
        #expect(!FileManager.default.fileExists(atPath: directory.path))
    }

    @Test("Trips are fetched once per forecast generation, never without calendars, and again when forced")
    func tripsFetchOncePerForecast() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("b", job: "car-2")]
        let coordinator = makeCoordinator(api, store: store)
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 0)
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 1)
        #expect(coordinator.evTrips.map(\.stableKey) == ["a:car-1", "b:car-2"])
        #expect(store.snapshot(for: scope)?.trips == coordinator.evTrips)
        await coordinator.refreshEvTripsIfNeeded(force: true)
        #expect(api.tripsFetchCount == 2)

        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:00:00Z")
        await coordinator.refreshEvCalendarForecast(bypassCooldown: true)
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 3)
    }

    @Test("A forecast with no calendars fetches no trips")
    func noCalendarsNoTrips() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(hasCalendars: false, vehicles: []))
        let coordinator = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: true)
        #expect(api.tripsFetchCount == 0)
    }

    @Test("A forecast applied after sign-out is not published or saved")
    func applyAfterSignOutIsDropped() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        coordinator.authenticationInvalidated()
        await coordinator.applyEvCalendarForecast(EvPlanFixtures.forecast())
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
    }

    @Test("A forecast for another home applied after a home switch is not published or saved")
    func applyForOtherHomeIsDropped() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        coordinator.selectSite("site-2")
        await coordinator.applyEvCalendarForecast(EvPlanFixtures.forecast(siteID: "site-1"))
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
        #expect(store.snapshot(for: SolarForecastSiteScope(accountScopeID: "account", siteID: "site-2")) == nil)
    }

    @Test("A forecast from before sign-out and sign-in again is dropped when its generation is known")
    func applyFromEarlierGenerationIsDropped() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        let earlier = coordinator.siteGeneration
        coordinator.authenticationInvalidated()
        coordinator.authenticationRestored()
        await coordinator.applyEvCalendarForecast(EvPlanFixtures.forecast(), generation: earlier)
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
    }

    @Test("Confirming a charge after sign-out publishes and saves nothing")
    func confirmAfterSignOutIsDropped() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        coordinator.authenticationInvalidated()
        let confirmed = await coordinator.confirmDetectedEvCharge(
            vehicleJobID: "car-1", socPct: 70, chargeEndedAt: "2026-12-10T01:00:00Z"
        )
        #expect(confirmed == false)
        #expect(coordinator.evForecastState == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
    }

    @Test("Trips for a forecast that a no-calendars forecast replaced mid-flight are dropped")
    func lateTripsAfterNoCalendarsForecast() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = [EvPlanFixtures.trip("a")]
        let coordinator = makeCoordinator(api, store: store)
        await coordinator.refreshEvCalendarForecast()
        api.holdTrips = true
        let refresh = Task { await coordinator.refreshEvTripsIfNeeded(force: false) }
        try await eventually { api.tripsArePending }
        await coordinator.applyEvCalendarForecast(
            EvPlanFixtures.forecast(hasCalendars: false, generatedAt: "2026-12-10T03:00:00Z", vehicles: [])
        )
        api.releaseTrips()
        await refresh.value
        #expect(coordinator.evTrips.isEmpty)
        #expect(store.snapshot(for: scope)?.trips.isEmpty == true)
    }

    @Test("A dropped trips answer does not make the gate think the current forecast has its trips")
    func droppedTripsLeaveTheGateOpen() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = [EvPlanFixtures.trip("a")]
        let coordinator = makeCoordinator(api, store: store)
        await coordinator.refreshEvCalendarForecast()
        api.holdTrips = true
        let refresh = Task { await coordinator.refreshEvTripsIfNeeded(force: false) }
        try await eventually { api.tripsArePending }
        let newer = EvPlanFixtures.forecast(generatedAt: "2026-12-10T03:00:00Z")
        await coordinator.applyEvCalendarForecast(newer)
        api.releaseTrips()
        await refresh.value
        #expect(coordinator.evTrips.isEmpty)
        api.holdTrips = false
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 2)
        #expect(coordinator.evTrips.map(\.stableKey) == ["a:car-1"])
    }

    @Test("Of two overlapping trips requests, the newest wins even if the older lands last")
    func newestTripsRequestWins() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        await coordinator.refreshEvCalendarForecast()
        api.holdTrips = true
        api.trips = [EvPlanFixtures.trip("old")]
        let first = Task { await coordinator.refreshEvTripsIfNeeded(force: true) }
        try await eventually { api.pendingTripsCount == 1 }
        api.trips = [EvPlanFixtures.trip("new")]
        let second = Task { await coordinator.refreshEvTripsIfNeeded(force: true) }
        try await eventually { api.pendingTripsCount == 2 }
        api.releaseTrips(at: 1)
        await second.value
        api.releaseTrips(at: 0)
        await first.value
        #expect(coordinator.evTrips.map(\.stableKey) == ["new:car-1"])
        #expect(store.snapshot(for: scope)?.trips.map(\.stableKey) == ["new:car-1"])
    }
}
