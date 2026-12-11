import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Records what the trips screen asks of the API, and holds the answers when told to.
@MainActor
final class TripsAPIStub: EvCalendarAPI {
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
    var holdFetch = false
    private var heldFetches: [CheckedContinuation<Void, Never>] = []
    var heldFetchCount: Int { heldFetches.count }

    func releaseFetches() {
        let all = heldFetches
        heldFetches = []
        all.forEach { $0.resume() }
    }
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
        if holdFetch { await withCheckedContinuation { heldFetches.append($0) } }
        if let fetchFailure { throw fetchFailure }
        return EvCalendarTripsResponse(trips: trips, ignoredLocations: [], home: home)
    }

    private func answer(_ call: Call) async throws -> EvTripMutationResponse {
        calls.append(call)
        if holdMutations { await withCheckedContinuation { held.append($0) } }
        if let mutationFailure { throw mutationFailure }
        trips = trips.map { trip in
            switch call {
            case .excluded(let id, let value): trip.id == id ? trip.with(excluded: value) : trip
            case .chained(let id, let value): trip.id == id ? trip.with(chainedFromPrevious: value) : trip
            case .ignored(let id): trip.id == id ? trip.with(excluded: true, skipReason: "ignored_location") : trip
            }
        }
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
final class TripsSession {
    var isCurrent = true
    private(set) var changes: [EvCalendarForecast?] = []
    func record(_ forecast: EvCalendarForecast?) { changes.append(forecast) }
}
