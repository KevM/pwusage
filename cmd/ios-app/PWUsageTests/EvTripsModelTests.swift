import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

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
    private let session = TripsSession()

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

    @Test("The row kept in sight is the picked trip, or the picked day's first")
    func focusedRow() async {
        let model = await make([
            Self.trip("a", id: 1), Self.trip("b", id: 2, day: "2026-12-12", hour: 9),
            Self.trip("c", id: 3, day: "2026-12-12", hour: 18)
        ])
        #expect(model.focusedRowKey == nil)
        model.tapTrip(Self.key("c"))
        #expect(model.focusedRowKey == Self.key("c"))
        model.tapDay("2026-12-12")
        #expect(model.focusedRowKey == Self.key("b"))
    }

    @Test("Routes: none for all, the way there for a trip, and a day's combined trips as a loop")
    func routeLegs() async {
        let model = await make([
            Self.trip("a", id: 1, hour: 9), Self.trip("b", id: 2, hour: 12, chained: true),
            Self.trip("c", id: 3, hour: 18), Self.trip("d", id: 4, hour: 20, excluded: true),
            Self.trip("e", id: 5, day: "2026-12-12")
        ])
        let places = ["a": 37.1, "b": 37.2, "c": 37.3, "d": 37.4, "e": 37.5]
        let stops = places.map { Self.stop($0.key, lat: $0.value, lon: -122) }
        func leg(_ from: Double, _ to: Double) -> EvRouteLeg {
            EvRouteLeg(
                from: EvLatLng(latitude: from, longitude: -122), to: EvLatLng(latitude: to, longitude: -122))
        }
        #expect(model.routeLegs(stops: stops, home: Self.home).isEmpty)
        model.tapDay("2026-12-11")
        #expect(model.routeLegs(stops: stops, home: Self.home)
            == [leg(37, 37.1), leg(37.1, 37.2), leg(37.2, 37), leg(37, 37.3)])
        model.tapTrip(Self.key("b"))
        #expect(model.routeLegs(stops: stops, home: Self.home) == [leg(37, 37.2)])
        model.tapTrip(Self.key("d"))
        #expect(model.routeLegs(stops: stops, home: Self.home).isEmpty, "a trip out of the plan has no route")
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
        api.fetchFailure = PWUsageAPIError.invalidResponse
        await model.reload()
        guard case .failed = model.phase else { Issue.record("expected failed"); return }
        api.fetchFailure = nil
        await model.reload()
        #expect(model.phase == .ready)
        #expect(model.days.isEmpty)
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

    @Test("A change made while the failure reload is awaited is sent, and stays shown")
    func changeDuringFailureReload() async throws {
        let model = await make([Self.trip("a", id: 1), Self.trip("b", id: 2, hour: 17)])
        api.mutationFailure = PWUsageAPIError.invalidResponse
        model.toggleExcluded(model.trips[0])
        api.holdFetch = true
        try await eventually { api.heldFetchCount == 1 }
        api.mutationFailure = nil
        model.toggleExcluded(model.trips[1])
        api.releaseFetches()
        await model.waitUntilIdle()
        #expect(api.calls == [.excluded(tripID: 1, true), .excluded(tripID: 2, true)])
        #expect(model.trips[1].excluded)
        #expect(!model.trips[0].excluded)
        #expect(session.changes.count == 1)
    }

    @Test("A reload that fails after a failed change keeps the list, with the message")
    func reloadFailsToo() async {
        let model = await make([Self.trip("a", id: 1)])
        api.mutationFailure = PWUsageAPIError.invalidResponse
        api.fetchFailure = PWUsageAPIError.invalidResponse
        model.toggleExcluded(model.trips[0])
        await model.waitUntilIdle()
        #expect(model.trips.count == 1)
        #expect(model.phase == .ready)
        #expect(model.mutationError != nil)
        // The rejected change isn't what the server holds, so it doesn't stay applied.
        #expect(!model.trips[0].excluded)
    }

    @Test("A trip that was taken out of the plan is never framed, even when it is the focus")
    func excludedTripIsNotFramed() async {
        let model = await make([Self.trip("a", id: 1), Self.trip("b", id: 2, hour: 17, excluded: true)])
        let stops = [Self.stop("a", lat: 37.1, lon: -122.1), Self.stop("b", lat: 37.2, lon: -122.2)]
        model.tapTrip(Self.key("b"))
        #expect(model.framedStops(in: stops).isEmpty)
        #expect(model.region(stops: stops, home: Self.home) == nil)
        #expect(model.pinnedStops(in: stops).map(\.eventUidHash) == ["a"])
        model.tapTrip(Self.key("a"))
        #expect(model.framedStops(in: stops).map(\.eventUidHash) == ["a"])
    }

    @Test("The screen stays open only while its car is among the jobs")
    func staysOpenWithItsCar() async {
        let model = await make([Self.trip("a", id: 1)])
        #expect(model.isOpen(forJobs: ["car-1", "car-2"]))
        #expect(!model.isOpen(forJobs: ["car-2"]))
        let allCars = await make([Self.trip("a", id: 1)], jobID: nil)
        #expect(allCars.isOpen(forJobs: []))
    }

    @Test("Nothing is sent once the sign-in or home has changed, even before the first request")
    func noSendWhenStale() async {
        let model = await make([Self.trip("a", id: 1)])
        model.toggleExcluded(model.trips[0])
        session.isCurrent = false
        await model.waitUntilIdle()
        #expect(api.calls.isEmpty)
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
