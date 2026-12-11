import MapKit
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Trip routes")
struct EvTripRoutesTests {
    /// Answers route requests, and holds them when told to.
    @MainActor
    private final class Directions {
        var asked: [EvRouteLeg] = []
        var fails = false
        var holds = false
        private var held: [CheckedContinuation<Void, Never>] = []
        var isHolding: Bool { !held.isEmpty }

        func route(_ leg: EvRouteLeg) async throws -> MKPolyline? {
            asked.append(leg)
            if holds { await withCheckedContinuation { held.append($0) } }
            if fails { throw MKError(.loadingThrottled) }
            return MKPolyline()
        }

        func release() {
            holds = false
            held.forEach { $0.resume() }
            held = []
        }
    }

    private static func place(_ latitude: Double) -> EvLatLng { EvLatLng(latitude: latitude, longitude: -122) }
    private static func stop(_ hash: String, _ latitude: Double) -> EvTransientMapStop {
        EvTransientMapStop(
            eventUidHash: hash, vehicleJobId: "car", date: "2026-12-11", title: hash, latitude: latitude,
            longitude: -122)
    }

    private let first = EvRouteLeg(from: Self.place(37), to: Self.place(37.1))
    private let second = EvRouteLeg(from: Self.place(37), to: Self.place(37.2))
    private let directions = Directions()

    private func makeRoutes() -> EvTripRoutes {
        EvTripRoutes(fetch: { [directions] in try await directions.route($0) })
    }

    @Test("The same drive is listed once, a stop at home adds none, and without a home there are no drives")
    func legEdges() {
        let gym = Self.stop("gym", 37.1), again = Self.stop("again", 37.1), atHome = Self.stop("home", 37)
        #expect(EvRouteLeg.legs(groups: [[gym], [again], [atHome], []], home: Self.place(37)) == [first])
        #expect(EvRouteLeg.legs(groups: [[gym]], home: nil).isEmpty)
    }

    @Test("Each drive is asked for once and then drawn from memory")
    func askedOnce() async {
        let routes = makeRoutes()
        await routes.load([first, second])
        await routes.load([second])
        #expect(directions.asked == [first, second])
        #expect(routes.drawn([second]).map(\.leg) == [second])
        #expect(routes.drawn([first, second]).count == 2)
    }

    @Test("A drive with no answer has no line, and is asked for again the next time")
    func failureAsksAgain() async {
        let routes = makeRoutes()
        directions.fails = true
        await routes.load([first])
        #expect(routes.drawn([first]).isEmpty)
        directions.fails = false
        await routes.load([first])
        #expect(directions.asked == [first, first])
        #expect(routes.drawn([first]).count == 1)
    }

    @Test("Moving on stops further requests, but keeps the answer already on its way, asked for once")
    func movingOn() async throws {
        let routes = makeRoutes()
        directions.holds = true
        let old = Task { await routes.load([first, second]) }
        try await eventually { directions.isHolding }
        old.cancel()
        let back = Task { await routes.load([first]) }
        try await staysTrue { directions.asked == [first] }
        directions.release()
        await old.value
        await back.value
        #expect(directions.asked == [first])
        #expect(routes.drawn([first]).count == 1)
    }

    @Test("Picking other drives in a hurry never has two requests out, and skips those passed over")
    func oneRequestAtATime() async throws {
        let third = EvRouteLeg(from: Self.place(37), to: Self.place(37.3))
        let routes = makeRoutes()
        directions.holds = true
        let old = Task { await routes.load([first]) }
        try await eventually { directions.isHolding }
        old.cancel()
        let passedOver = Task { await routes.load([second]) }
        try await staysTrue { directions.asked == [first] }
        passedOver.cancel()
        let latest = Task { await routes.load([third]) }
        try await staysTrue { directions.asked == [first] }
        directions.release()
        await old.value
        await passedOver.value
        await latest.value
        #expect(directions.asked == [first, third])
        #expect(routes.drawn([first, second, third]).map(\.leg) == [first, third])
    }

    @Test("A drive that fails while another pick waits for it is not asked for twice in a row")
    func joinedFailure() async throws {
        let routes = makeRoutes()
        directions.holds = true
        directions.fails = true
        let old = Task { await routes.load([first]) }
        try await eventually { directions.isHolding }
        let joined = Task { await routes.load([first]) }
        try await staysTrue { directions.asked == [first] }
        directions.release()
        await old.value
        await joined.value
        #expect(directions.asked == [first])
    }
}
