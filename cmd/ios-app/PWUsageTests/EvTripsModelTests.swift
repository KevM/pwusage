import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Records what the trips screen asks of the API, and holds the answers when told to.
@MainActor
private final class TripsAPIStub: EvCalendarAPI {
    enum Call: Equatable {
        case excluded(tripID: Int, Bool)
        case chained(tripID: Int, Bool)
        case ignored(tripID: Int)
    }

    var trips: [EvTripForecast] = []
    var home: EvLatLng?
    var fetchFailure: (any Error)?
    var mutationFailure: (any Error)?
    var holdMutations = false
    private(set) var calls: [Call] = []
    private(set) var fetchCount = 0
    private var held: [CheckedContinuation<Void, Never>] = []
    var heldCount: Int { held.count }

    func releaseMutations() {
        let all = held
        held = []
        all.forEach { $0.resume() }
    }

    func fetchEvCalendarTrips(siteID _: String) async throws -> EvCalendarTripsResponse {
        fetchCount += 1
        if let fetchFailure { throw fetchFailure }
        return EvCalendarTripsResponse(trips: trips, ignoredLocations: [], home: home)
    }

    private func answer(_ call: Call) async throws -> EvTripMutationResponse {
        calls.append(call)
        if holdMutations { await withCheckedContinuation { held.append($0) } }
        if let mutationFailure { throw mutationFailure }
        return EvTripMutationResponse(trips: trips, forecast: EvPlanFixtures.forecast())
    }

    func setEvTripExcluded(siteID _: String, tripID: Int, excluded: Bool) async throws -> EvTripMutationResponse {
        try await answer(.excluded(tripID: tripID, excluded))
    }

    func setEvTripChained(siteID _: String, tripID: Int, chained: Bool) async throws -> EvTripMutationResponse {
        try await answer(.chained(tripID: tripID, chained))
    }

    func ignoreEvTripLocation(siteID _: String, tripID: Int, label _: String?) async throws -> EvTripMutationResponse {
        try await answer(.ignored(tripID: tripID))
    }

    func fetchEvCalendarForecast(siteID _: String, syncIfStale _: Bool) async throws -> EvCalendarForecast {
        fatalError("unused")
    }

    func syncEvCalendar(siteID _: String, force _: Bool) async throws -> EvCalendarForecast { fatalError("unused") }
    func fetchEvTransientMapStops(siteID _: String, date _: String?) async throws -> EvTransientMapStopsResponse {
        fatalError("unused")
    }

    func addEvIgnoredLocation(siteID _: String, location _: String, label _: String?) async throws
        -> EvTripMutationResponse { fatalError("unused") }
    func removeEvIgnoredLocation(siteID _: String, ignoredID _: Int) async throws -> EvTripMutationResponse {
        fatalError("unused")
    }

    func fetchEvCalendarSubscriptions(siteID _: String) async throws -> EvCalendarSubscriptionsResponse {
        fatalError("unused")
    }

    func createEvCalendarSubscription(
        siteID _: String, url _: String, label _: String, taggedOnly _: Bool, maxRoundTripMiles _: Double
    ) async throws -> EvSubscriptionMutationResponse { fatalError("unused") }
    func updateEvCalendarSubscription(
        siteID _: String, subscriptionID _: String, label _: String, taggedOnly _: Bool, maxRoundTripMiles _: Double
    ) async throws -> EvSubscriptionMutationResponse { fatalError("unused") }
    func deleteEvCalendarSubscription(siteID _: String, subscriptionID _: String) async throws
        -> [EvCalendarSubscription] { fatalError("unused") }
    func confirmDetectedEvCharge(
        siteID _: String, vehicleJobID _: String, socPct _: Double, chargeEndedAt _: String
    ) async throws -> EvCalendarForecast { fatalError("unused") }
    func dismissDetectedEvCharge(siteID _: String, chargeEndedAt _: String) async throws -> EvCalendarForecast {
        fatalError("unused")
    }
}

@MainActor
private final class Session {
    var isCurrent = true
    private(set) var changes: [EvCalendarForecast?] = []
    func record(_ forecast: EvCalendarForecast?) { changes.append(forecast) }
}

@MainActor
@Suite("EvTripsModel")
struct EvTripsModelTests {
    private static func trip(
        _ hash: String, id: Int, day: String = "2026-12-11", hour: Int = 15, job: String = "car-1",
        excluded: Bool = false, skip: String? = nil, chained: Bool = false
    ) -> EvTripForecast {
        let time = String(format: "%02d", hour)
        return EvTripForecast(
            id: id, subscriptionId: "sub-1", vehicleJobId: job, eventUidHash: hash, date: day,
            startAt: "\(day)T\(time):00:00Z", endAt: "\(day)T\(time):59:00Z", displayTitle: "Trip \(hash)",
            distanceMiles: 8, estimatedWallKwh: 2, chainedFromPrevious: chained, excluded: excluded, skipReason: skip)
    }

    private static func key(_ hash: String, job: String = "car-1") -> String {
        EvTripForecast.stableKey(eventUidHash: hash, vehicleJobId: job)
    }

    private static func stop(
        _ hash: String, lat: Double, lon: Double, day: String = "2026-12-11"
    ) -> EvTransientMapStop {
        EvTransientMapStop(
            eventUidHash: hash, vehicleJobId: "car-1", date: day, title: "Trip \(hash)", latitude: lat, longitude: lon)
    }

    private static let home = EvLatLng(latitude: 37.0, longitude: -122.0)

    private let api = TripsAPIStub()
    private let session = Session()

    private func make(_ trips: [EvTripForecast], jobID: String? = "car-1") async -> EvTripsModel {
        api.trips = trips
        api.home = Self.home
        let model = EvTripsModel(
            api: api, siteID: "site-1", jobID: jobID,
            isCurrent: { session.isCurrent }, onChanged: { session.record($0) })
        await model.reload()
        return model
    }

    // MARK: Days and focus

    @Test("Trips group by day in order, for the open car only")
    func daysInOrder() async {
        let model = await make([
            Self.trip("c", id: 3, day: "2026-12-12", hour: 9),
            Self.trip("b", id: 2, day: "2026-12-11", hour: 18),
            Self.trip("a", id: 1, day: "2026-12-11", hour: 8),
            Self.trip("x", id: 4, day: "2026-12-11", hour: 7, job: "car-2")
        ])
        #expect(model.days.map(\.date) == ["2026-12-11", "2026-12-12"])
        #expect(model.days[0].groups.flatMap(\.trips).map(\.eventUidHash) == ["a", "b"])
        #expect(model.days[1].groups.flatMap(\.trips).map(\.eventUidHash) == ["c"])
    }

    @Test("Excluded and skipped trips stay in the list, with their reason")
    func skippedStayListed() async {
        let model = await make([
            Self.trip("a", id: 1), Self.trip("b", id: 2, excluded: true),
            Self.trip("c", id: 3, skip: "location_not_found")
        ])
        #expect(model.days.flatMap(\.groups).flatMap(\.trips).count == 3)
        #expect(model.plannedCount == 1)
        #expect(model.isPlanned(model.trips[2]) == false)
    }

    @Test("Focus on a day frames that day's planned stops plus home")
    func dayFraming() async {
        let model = await make([
            Self.trip("a", id: 1), Self.trip("b", id: 2, hour: 17),
            Self.trip("c", id: 3, day: "2026-12-12"), Self.trip("d", id: 4, excluded: true)
        ])
        let stops = [
            Self.stop("a", lat: 37.1, lon: -122.1), Self.stop("b", lat: 37.2, lon: -122.2),
            Self.stop("c", lat: 38.0, lon: -121.0, day: "2026-12-12"), Self.stop("d", lat: 40, lon: -120)
        ]
        model.tapDay("2026-12-11")
        #expect(model.focus == .day("2026-12-11"))
        let expected = EvMapFit.region(
            home: Self.home,
            stops: [EvLatLng(latitude: 37.1, longitude: -122.1), EvLatLng(latitude: 37.2, longitude: -122.2)])
        #expect(model.region(stops: stops, home: Self.home) == expected)
    }

    @Test("All frames every planned stop; a trip with no stop leaves the map where it is")
    func allAndMissingStop() async {
        let model = await make([Self.trip("a", id: 1), Self.trip("b", id: 2, hour: 17)])
        let stops = [Self.stop("a", lat: 37.1, lon: -122.1)]
        #expect(model.region(stops: stops, home: Self.home) != nil)
        model.tapTrip(Self.key("b"))
        #expect(model.focus == .trip(Self.key("b")))
        #expect(model.region(stops: stops, home: Self.home) == nil)
        model.tapTrip(Self.key("a"))
        #expect(model.region(stops: stops, home: Self.home) == EvMapFit.region(
            home: Self.home, stops: [EvLatLng(latitude: 37.1, longitude: -122.1)]))
    }

    @Test("Tapping the focused trip or day again, or Show All, returns to all")
    func tapsToggle() async {
        let model = await make([Self.trip("a", id: 1)])
        model.tapTrip(Self.key("a"))
        model.tapTrip(Self.key("a"))
        #expect(model.focus == .all)
        model.tapDay("2026-12-11")
        model.tapDay("2026-12-11")
        #expect(model.focus == .all)
        model.tapTrip(Self.key("a"))
        model.showAll()
        #expect(model.focus == .all)
    }

    @Test("Excluding the focused trip returns to all; excluding another leaves the focus")
    func excludingFocusedTrip() async {
        let model = await make([Self.trip("a", id: 1), Self.trip("b", id: 2, hour: 17)])
        model.tapTrip(Self.key("a"))
        model.toggleExcluded(model.trips[1])
        #expect(model.focus == .trip(Self.key("a")))
        model.toggleExcluded(model.trips[0])
        #expect(model.focus == .all)
        await model.waitUntilIdle()
    }

    @Test("A day with no planned trip left can't stay focused; ignoring a place counts as excluding")
    func dayEmptiesAndIgnore() async {
        let model = await make([Self.trip("a", id: 1), Self.trip("b", id: 2, day: "2026-12-12")])
        model.tapDay("2026-12-11")
        model.ignorePlace(model.trips[0])
        #expect(model.focus == .all)
        #expect(model.trips[0].excluded)
        #expect(model.trips[0].skipReason == "ignored_location")
        await model.waitUntilIdle()
    }

    // MARK: Loading

    @Test("States: loading, ready with nothing, and a failure with its message")
    func phases() async {
        let model = EvTripsModel(api: api, siteID: "s", jobID: "car-1", isCurrent: { true }, onChanged: { _ in })
        #expect(model.phase == .loading)
        await model.reload()
        #expect(model.phase == .ready)
        #expect(model.days.isEmpty)
        api.fetchFailure = PWUsageAPIError.invalidResponse
        await model.reload()
        guard case .failed = model.phase else { Issue.record("expected failed"); return }
    }

    @Test("A load that finishes after sign-out or a home switch changes nothing")
    func lateLoad() async {
        api.trips = [Self.trip("a", id: 1)]
        let model = EvTripsModel(
            api: api, siteID: "s", jobID: "car-1", isCurrent: { session.isCurrent }, onChanged: { _ in })
        session.isCurrent = false
        await model.reload()
        #expect(model.trips.isEmpty)
        #expect(model.phase == .loading)
    }

    // MARK: Mutation queue

    @Test("Quick repeated toggles send the last state once, then the page is told")
    func lastToggleWins() async {
        let model = await make([Self.trip("a", id: 7)])
        let original = model.trips[0]
        model.toggleExcluded(original)
        model.toggleExcluded(model.trips[0])
        model.toggleExcluded(model.trips[0])
        #expect(model.trips[0].excluded)
        await model.waitUntilIdle()
        #expect(api.calls == [.excluded(tripID: 7, true)])
        #expect(session.changes.count == 1)
    }

    @Test("Different trips are sent in the order they were changed")
    func order() async {
        let model = await make([Self.trip("a", id: 1), Self.trip("b", id: 2, hour: 17)])
        model.toggleCombined(model.trips[1])
        model.toggleExcluded(model.trips[0])
        await model.waitUntilIdle()
        #expect(api.calls == [.chained(tripID: 2, true), .excluded(tripID: 1, true)])
    }

    @Test("A change made while one is on the wire is sent after it, and an answer doesn't undo it")
    func changeDuringFlight() async throws {
        let model = await make([Self.trip("a", id: 1), Self.trip("b", id: 2, hour: 17)])
        api.holdMutations = true
        model.toggleExcluded(model.trips[0])
        try await eventually { api.heldCount == 1 }
        model.toggleExcluded(model.trips[1])
        api.releaseMutations()
        try await eventually { api.heldCount == 1 }
        api.releaseMutations()
        await model.waitUntilIdle()
        #expect(api.calls.count == 2)
    }

    @Test("A failure shows its message and loads the trips again")
    func failureReloads() async {
        let model = await make([Self.trip("a", id: 1)])
        api.mutationFailure = PWUsageAPIError.invalidResponse
        model.toggleExcluded(model.trips[0])
        #expect(model.trips[0].excluded)
        await model.waitUntilIdle()
        #expect(model.mutationError != nil)
        #expect(api.fetchCount == 2)
        #expect(session.changes.isEmpty)
    }

    @Test("Combine and ignore send their own requests")
    func combineAndIgnore() async {
        let model = await make([Self.trip("a", id: 1), Self.trip("b", id: 2, hour: 17)])
        model.toggleCombined(model.trips[1])
        #expect(model.trips[1].chainedFromPrevious)
        model.ignorePlace(model.trips[0])
        await model.waitUntilIdle()
        #expect(api.calls == [.chained(tripID: 2, true), .ignored(tripID: 1)])
    }

    @Test("Late answers after sign-out or a home switch do nothing")
    func lateMutation() async throws {
        let model = await make([Self.trip("a", id: 1)])
        api.holdMutations = true
        model.toggleExcluded(model.trips[0])
        try await eventually { api.heldCount == 1 }
        api.trips = []
        session.isCurrent = false
        api.releaseMutations()
        await model.waitUntilIdle()
        #expect(session.changes.isEmpty)
        #expect(model.trips.count == 1)
        #expect(api.fetchCount == 1)
    }
}

@Suite("A trip's detail line")
struct EvTripDetailTests {
    private func trip(
        excluded: Bool = false, skip: String? = nil, miles: Double? = 8.2, kwh: Double? = 2
    ) -> EvTripForecast {
        EvTripForecast(
            id: 1, subscriptionId: "s", vehicleJobId: "car-1", eventUidHash: "a", date: "2026-12-11",
            startAt: "2026-12-11T15:00:00Z", endAt: "2026-12-11T16:00:00Z", displayTitle: "Gym",
            distanceMiles: miles, estimatedWallKwh: kwh, chainedFromPrevious: false, excluded: excluded,
            skipReason: skip)
    }

    private let english = Locale(identifier: "en_US")

    @Test("A planned trip shows its start in the home's zone, miles and kWh")
    func planned() {
        #expect(trip().detail(timeZoneID: "America/Los_Angeles", locale: english) == "7:00\u{202F}AM · 8.2 mi · 2 kWh")
    }

    @Test("An excluded trip says so, and a skipped one gives its reason")
    func dimmed() {
        #expect(trip(excluded: true).detail(timeZoneID: "UTC", locale: english) == "3:00\u{202F}PM · Excluded")
        let located = trip(skip: "location_not_found").detail(timeZoneID: "UTC", locale: english)
        #expect(located == "3:00\u{202F}PM · Location not found")
    }

    @Test("A trip with no distance or energy shows just its start")
    func bare() {
        #expect(trip(miles: nil, kwh: nil).detail(timeZoneID: "UTC", locale: english) == "3:00\u{202F}PM")
    }
}

@MainActor
@Suite("The session a trips screen opened under")
struct EvTripsSessionTests {
    @Test("Current until sign-out, a home switch or a new sign-in")
    func current() {
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: DemoAPI(), accountScopeID: "account", now: { Date() }, timerInterval: nil)
        let generation = coordinator.siteGeneration
        #expect(coordinator.isCurrentEvSession(siteID: "site-1", generation: generation))
        #expect(!coordinator.isCurrentEvSession(siteID: "site-2", generation: generation))
        #expect(!coordinator.isCurrentEvSession(siteID: "site-1", generation: generation + 1))
        coordinator.requiresSignIn = true
        #expect(!coordinator.isCurrentEvSession(siteID: "site-1", generation: generation))
    }
}
