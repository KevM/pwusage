import Foundation
import PWUsageCore

/// The trip stops and home for the map. Apple Maps terms: kept in memory for the session only, so this is
/// deliberately not `Codable`, is never written to disk and is never logged.
struct EvMapStops: Equatable {
    let home: EvLatLng?
    let stops: [EvTransientMapStop]
    let fetchedAt: Date
    /// The planned trips these were fetched for, so a plan that gains a trip is noticed.
    let plannedKeys: Set<String>

    /// How long an answer is reused. The server downloads the calendar and geocodes when its own cache is cold.
    static let reuseInterval: TimeInterval = 30 * 60
    /// How long after a failed request an unforced call waits before asking again.
    static let retryInterval: TimeInterval = 5 * 60

    /// The trips the map may show: those the plan counts, on any car.
    static func plannedKeys(of trips: [EvSavedTrip]) -> Set<String> {
        Set(trips.filter { !$0.excluded && $0.skipReason == nil }.map(\.stableKey))
    }

    /// Whether these stops serve a plan of `keys`: every planned trip was fetched for. A trip taken out of the plan
    /// needs no new fetch (which could make the server geocode again), only one added does.
    func isCurrent(for keys: Set<String>, now: Date) -> Bool {
        keys.isSubset(of: plannedKeys) && now.timeIntervalSince(fetchedAt) < Self.reuseInterval
    }
}

/// Bookkeeping for the one request for stops, which is not published: nothing draws from it. The coordinator owns
/// the request, so a caller going away (its view's task restarting) never cancels it.
struct EvMapStopsRequest {
    /// Counts resets and requests, so only the newest request may apply its answer.
    var token = 0
    /// The request on the wire; callers that find it wait for its answer.
    var task: Task<Void, Never>?
    var lastFailureAt: Date?

    /// Starts over for another home or after sign-out; the request still on the wire is cancelled and no longer
    /// matches.
    mutating func reset() {
        token += 1
        task?.cancel()
        task = nil
        lastFailureAt = nil
    }

    func isWaitingToRetry(now: Date) -> Bool {
        lastFailureAt.map { now.timeIntervalSince($0) < EvMapStops.retryInterval } ?? false
    }
}

/// Bookkeeping for the one request for trips, owned by the coordinator like `EvMapStopsRequest`.
struct EvTripsRequest {
    /// Counts resets and requests, so only the newest request may apply its answer.
    var token = 0
    /// The forecast `generatedAt` whose trips were requested, so each forecast fetches its trips once.
    var requestedFor: String?
    var task: Task<Void, Never>?

    mutating func reset() {
        token += 1
        task?.cancel()
        task = nil
        requestedFor = nil
    }
}
