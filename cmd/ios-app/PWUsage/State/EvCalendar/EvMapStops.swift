import Foundation
import PWUsageCore

/// The trip stops and home for the map. Apple Maps terms: kept in memory for the session only, so this is
/// deliberately not `Codable`, is never written to disk and is never logged.
struct EvMapStops: Equatable {
    let home: EvLatLng?
    let stops: [EvTransientMapStop]
    let fetchedAt: Date
    /// The planned trips these were fetched for, so a changed plan is noticed.
    let plannedKeys: Set<String>

    /// How long an answer is reused. The server downloads the calendar and geocodes when its own cache is cold.
    static let reuseInterval: TimeInterval = 30 * 60
    /// How long after a failed request an unforced call waits before asking again.
    static let retryInterval: TimeInterval = 5 * 60

    /// The trips the map may show: those the plan counts, on any car.
    static func plannedKeys(of trips: [EvSavedTrip]) -> Set<String> {
        Set(trips.filter { !$0.excluded && $0.skipReason == nil }.map(\.stableKey))
    }

    func isCurrent(for keys: Set<String>, now: Date) -> Bool {
        plannedKeys == keys && now.timeIntervalSince(fetchedAt) < Self.reuseInterval
    }
}

/// Bookkeeping for the one request for stops, which is not published: nothing draws from it.
struct EvMapStopsRequest {
    /// Counts resets and requests, so only the newest request may apply its answer.
    var token = 0
    var isInFlight = false
    var lastFailureAt: Date?

    /// Starts over for another home or after sign-out; an answer still on the wire no longer matches.
    mutating func reset() {
        token += 1
        isInFlight = false
        lastFailureAt = nil
    }

    func isWaitingToRetry(now: Date) -> Bool {
        lastFailureAt.map { now.timeIntervalSince($0) < EvMapStops.retryInterval } ?? false
    }
}
