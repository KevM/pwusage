import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Trip map stops in the coordinator")
struct EvMapStopsCoordinatorTests {
    let clock = TestClock("2026-12-10T02:00:00Z")
    static let home = EvLatLng(latitude: 37.0, longitude: -122.0)

    static func stop(_ hash: String) -> EvTransientMapStop {
        EvTransientMapStop(
            eventUidHash: hash, vehicleJobId: "car-1", date: "2026-12-11", title: "Stop \(hash)",
            latitude: 37.1, longitude: -122.1)
    }

    /// A coordinator with a loaded forecast and the trips `keys` name, ready to ask for stops.
    func makeReady(
        trips keys: [String] = ["a", "b"]
    ) async -> (DashboardCoordinator, EvCalendarCoordinatorAPIStub) {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = keys.map { EvPlanFixtures.trip($0) }
        api.mapStops = EvTransientMapStopsResponse(home: Self.home, stops: keys.map(Self.stop))
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: "account", now: { clock.date }, timerInterval: nil)
        coordinator.evChargeNotificationScheduler = nil
        coordinator.evPlanStore = EvPlanFixtures.makeStore()
        coordinator.restoreEvPlan()
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        return (coordinator, api)
    }

    @Test("Stops are fetched into memory, with home and the time they arrived")
    func fetches() async {
        let (coordinator, api) = await makeReady()
        #expect(coordinator.evMapStops == nil)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
        #expect(coordinator.evMapStops?.home == Self.home)
        #expect(coordinator.evMapStops?.stops.map(\.id) == ["a:car-1", "b:car-1"])
        #expect(coordinator.evMapStops?.fetchedAt == clock.date)
    }

    @Test("Nothing is fetched before trips have landed, or for a home without calendars")
    func needsTrips() async {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: "account", now: { clock.date }, timerInterval: nil)
        coordinator.evChargeNotificationScheduler = nil
        coordinator.evPlanStore = EvPlanFixtures.makeStore()
        coordinator.restoreEvPlan()
        await coordinator.refreshEvMapStopsIfNeeded(force: true)
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvMapStopsIfNeeded(force: true)
        #expect(api.mapStopsFetchCount == 0)
        let plain = DashboardCoordinator(siteID: "site-1", api: NoCalendarAPI(), timerInterval: nil)
        await plain.refreshEvMapStopsIfNeeded(force: true)
        #expect(plain.evMapStops == nil)
    }

    @Test("The full-screen map asks again for trips that failed on the page, and then gets its stops")
    func retriesFailedTrips() async {
        let (coordinator, api) = await makeReady(trips: [])
        api.trips = [EvPlanFixtures.trip("a")]
        api.mapStops = EvTransientMapStopsResponse(home: Self.home, stops: [Self.stop("a")])
        api.tripsFailure = PWUsageAPIError.invalidResponse
        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T01:59:00Z")
        await coordinator.refreshEvCalendarForecast(bypassCooldown: true)
        await coordinator.refreshEvTripsAndMapStopsIfNeeded()
        #expect(!coordinator.evTripsAreKnown)
        #expect(api.mapStopsFetchCount == 0)
        api.tripsFailure = nil
        await coordinator.refreshEvTripsAndMapStopsIfNeeded()
        #expect(coordinator.evMapStops?.stops.map(\.id) == ["a:car-1"])
        let tripsFetches = api.tripsFetchCount
        await coordinator.refreshEvTripsAndMapStopsIfNeeded()
        #expect(api.tripsFetchCount == tripsFetches)
        #expect(api.mapStopsFetchCount == 1)
    }

    @Test("Stops are reused for 30 minutes and fetched again after")
    func reuseWindow() async {
        let (coordinator, api) = await makeReady()
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        clock.date = clock.date.addingTimeInterval(29 * 60)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
        clock.date = clock.date.addingTimeInterval(2 * 60)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 2)
        #expect(coordinator.evMapStops?.fetchedAt == clock.date)
    }

    @Test("Stops are fetched early when the planned trips change, or on force")
    func earlyFetches() async {
        let (coordinator, api) = await makeReady()
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("c")]
        await coordinator.refreshEvTripsIfNeeded(force: true)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 2)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 2)
        await coordinator.refreshEvMapStopsIfNeeded(force: true)
        #expect(api.mapStopsFetchCount == 3)
    }

    @Test("A trip that leaves the plan keeps the stops; a changed title doesn't fetch either")
    func plannedSetOnly() async {
        let (coordinator, api) = await makeReady()
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        let renamed = EvPlanFixtures.trip("a")
        api.trips = [
            EvTripForecast(
                id: 9, subscriptionId: "sub-1", vehicleJobId: "car-1", eventUidHash: "a", date: "2026-12-11",
                startAt: renamed.startAt, endAt: renamed.endAt, displayTitle: "Renamed", distanceMiles: 1,
                estimatedWallKwh: 1, chainedFromPrevious: false, excluded: false, skipReason: nil),
            EvPlanFixtures.trip("b")
        ]
        await coordinator.refreshEvTripsIfNeeded(force: true)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
        api.trips = [EvPlanFixtures.trip("a")]
        await coordinator.refreshEvTripsIfNeeded(force: true)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
    }

    @Test("A forced ask during a request waits for it, then fetches once more; forced asks share that one")
    func forcedAskDuringARequestFetchesAgain() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        let forced = (0 ..< 2).map { _ in Task { await coordinator.refreshEvMapStopsIfNeeded(force: true) } }
        try await staysTrue { api.mapStopsFetchCount == 1 }
        api.holdMapStops = false
        api.releaseMapStops()
        await first.value
        for ask in forced { await ask.value }
        #expect(api.mapStopsFetchCount == 2)
    }

    @Test("Only one request is in flight at a time")
    func oneInFlight() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        let others = [Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) },
                      Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }]
        for _ in 0 ..< 5 { await Task.yield() }
        #expect(api.mapStopsFetchCount == 1)
        api.releaseMapStops()
        await first.value
        for other in others { await other.value }
        #expect(api.mapStopsFetchCount == 1)
        #expect(coordinator.evMapStops != nil)
    }

    @Test("A plan that changes during a fetch is fetched again once, so the stops match what is shown")
    func planChangesWhileFetching() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("c")]
        await coordinator.refreshEvTripsIfNeeded(force: true)
        // Asking now finds the fetch in flight and waits for it; the plan it was fetched for is out of date.
        let second = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        for _ in 0 ..< 5 { await Task.yield() }
        #expect(api.mapStopsFetchCount == 1)
        api.holdMapStops = false
        api.releaseMapStops()
        await first.value
        await second.value
        #expect(api.mapStopsFetchCount == 2)
        #expect(coordinator.evMapStops?.plannedKeys == ["a:car-1", "c:car-1"])
    }

    @Test("A plan that changes during a fetch that then fails doesn't loop")
    func planChangesWhileFailing() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        api.mapStopsFailure = PWUsageAPIError.invalidResponse
        let first = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("c")]
        await coordinator.refreshEvTripsIfNeeded(force: true)
        api.releaseMapStops()
        await first.value
        #expect(api.mapStopsFetchCount == 1)
    }

    @Test("A fetch whose caller was cancelled, over a plan that has gained a trip, is asked again")
    func cancelledOverChangedPlan() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("c")]
        await coordinator.refreshEvTripsIfNeeded(force: true)
        first.cancel()
        api.holdMapStops = false
        api.releaseMapStops()
        await first.value
        try await eventually { api.mapStopsFetchCount == 2 }
        try await eventually { coordinator.evMapStops?.plannedKeys == ["a:car-1", "c:car-1"] }
    }

    @Test("A caller that is cancelled doesn't cancel the request: the next caller gets the answer, from one request")
    func cancelledCallerKeepsTheRequest() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        let second = Task { () -> Bool in
            await coordinator.refreshEvMapStopsIfNeeded(force: false)
            return coordinator.evMapStops != nil
        }
        // The first caller is a view task a car switch restarted; the second is the new car's.
        first.cancel()
        for _ in 0 ..< 5 { await Task.yield() }
        api.holdMapStops = false
        api.releaseMapStops()
        await first.value
        #expect(await second.value)
        #expect(api.mapStopsFetchCount == 1)
        #expect(coordinator.evMapStops?.plannedKeys == ["a:car-1", "b:car-1"])
    }

    @Test("A trips caller that is cancelled doesn't cancel the request: the next caller gets the answer")
    func cancelledCallerKeepsTheTripsRequest() async throws {
        let (coordinator, api) = await makeReady(trips: [])
        api.trips = [EvPlanFixtures.trip("a")]
        api.holdTrips = true
        let first = Task { await coordinator.refreshEvTripsIfNeeded(force: true) }
        try await eventually { api.tripsArePending }
        let second = Task { await coordinator.refreshEvTripsIfNeeded(force: false) }
        first.cancel()
        for _ in 0 ..< 5 { await Task.yield() }
        api.holdTrips = false
        api.releaseTrips()
        await first.value
        await second.value
        #expect(api.tripsFetchCount == 2)
        #expect(coordinator.evTrips.map(\.stableKey) == ["a:car-1"])
        #expect(coordinator.evTripsAreKnown)
    }

    @Test("A caller that finds a request running returns only once it has answered")
    func callersWaitForTheAnswer() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        let waiter = Task { () -> Bool in
            await coordinator.refreshEvMapStopsIfNeeded(force: false)
            return coordinator.evMapStops != nil
        }
        for _ in 0 ..< 5 { await Task.yield() }
        api.releaseMapStops()
        #expect(await waiter.value)
        await first.value
        #expect(api.mapStopsFetchCount == 1)
    }

    @Test("Stops planned for fewer trips than were fetched are current: an exclusion doesn't fetch again")
    func subsetIsCurrent() async {
        let (coordinator, api) = await makeReady(trips: ["a", "b", "c"])
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("b")]
        await coordinator.refreshEvTripsIfNeeded(force: true)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("b"), EvPlanFixtures.trip("d")]
        await coordinator.refreshEvTripsIfNeeded(force: true)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 2)
    }

    @Test("A failure keeps earlier stops and does not retry in a loop until the wait passes or on force")
    func failureBacksOff() async {
        let (coordinator, api) = await makeReady()
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        let earlier = coordinator.evMapStops
        api.mapStopsFailure = PWUsageAPIError.invalidResponse
        await coordinator.refreshEvMapStopsIfNeeded(force: true)
        #expect(coordinator.evMapStops == earlier)
        #expect(api.mapStopsFetchCount == 2)
        clock.date = clock.date.addingTimeInterval(31 * 60)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 3)
        for _ in 0 ..< 5 { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        #expect(api.mapStopsFetchCount == 3)
        #expect(coordinator.evMapStops == earlier)
        clock.date = clock.date.addingTimeInterval(6 * 60)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 4)
    }

    @Test("A first failure leaves no stops and does not retry in a loop")
    func firstFailure() async {
        let (coordinator, api) = await makeReady()
        api.mapStopsFailure = PWUsageAPIError.invalidResponse
        for _ in 0 ..< 5 { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        #expect(api.mapStopsFetchCount == 1)
        #expect(coordinator.evMapStops == nil)
    }

    @Test("Stops are dropped on sign-out and home switch, and an answer that lands after is ignored")
    func dropped() async throws {
        for signOut in [true, false] {
            let (coordinator, api) = await makeReady()
            await coordinator.refreshEvMapStopsIfNeeded(force: false)
            #expect(coordinator.evMapStops != nil)
            if signOut { coordinator.authenticationInvalidated() } else { coordinator.selectSite("site-2") }
            #expect(coordinator.evMapStops == nil)

            let (late, lateAPI) = await makeReady()
            lateAPI.holdMapStops = true
            let request = Task { await late.refreshEvMapStopsIfNeeded(force: false) }
            try await eventually { lateAPI.mapStopsArePending }
            if signOut { late.authenticationInvalidated() } else { late.selectSite("site-2") }
            lateAPI.releaseMapStops()
            await request.value
            #expect(late.evMapStops == nil)
            _ = api
        }
    }

    @Test("A dropped answer gives the gate back, so the next home can ask")
    func droppedReleasesGate() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        let request = Task { await coordinator.refreshEvMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        coordinator.selectSite("site-2")
        api.releaseMapStops()
        await request.value
        api.holdMapStops = false
        api.forecast = EvPlanFixtures.forecast(siteID: "site-2")
        await coordinator.refreshEvCalendarForecast(bypassCooldown: true)
        await coordinator.refreshEvTripsIfNeeded(force: true)
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        #expect(coordinator.evMapStops != nil)
    }

    @Test("A forecast with no calendars drops the stops")
    func noCalendarsDrops() async {
        let (coordinator, api) = await makeReady()
        await coordinator.refreshEvMapStopsIfNeeded(force: false)
        api.forecast = EvPlanFixtures.forecast(hasCalendars: false, vehicles: [])
        await coordinator.refreshEvCalendarForecast(bypassCooldown: true)
        #expect(coordinator.evMapStops == nil)
    }
}
