#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// What the trips section of a car's page lists: the next three planned trips and the counts behind it.
public struct EvTripSummary: Equatable, Sendable {
    public let next: [EvSavedTrip]
    public let plannedCount: Int
    public let unlocatedCount: Int

    public init(trips: [EvSavedTrip], jobID: String, now: Date) {
        let upcoming: [(trip: EvSavedTrip, start: Date)] = trips.compactMap { trip in
            guard trip.vehicleJobID == jobID, !trip.excluded,
                  let end = EvChargeNotificationPlanner.parseISO(trip.endAt), end > now,
                  let start = EvChargeNotificationPlanner.parseISO(trip.startAt)
            else { return nil }
            return (trip, start)
        }
        let planned = upcoming.filter { $0.trip.skipReason == nil }.sorted { $0.start < $1.start }
        next = planned.prefix(3).map(\.trip)
        plannedCount = planned.count
        unlocatedCount = upcoming.count { $0.trip.skipReason == "location_not_found" }
    }
}
