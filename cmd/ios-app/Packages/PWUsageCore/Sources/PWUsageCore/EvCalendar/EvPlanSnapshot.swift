#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

extension EvTripForecast {
    /// Stable identity across server re-syncs (where DB auto-increment `id` changes on `DELETE + INSERT`).
    /// The one rule for trip identity: saved trips and the app's rows both use it.
    public var stableKey: String { Self.stableKey(eventUidHash: eventUidHash, vehicleJobId: vehicleJobId) }

    public static func stableKey(eventUidHash: String, vehicleJobId: String) -> String {
        "\(eventUidHash):\(vehicleJobId)"
    }
}

/// A trip as saved to disk. Holds only what the page needs to list it: no distance, kWh or coordinates.
public struct EvSavedTrip: Codable, Equatable, Sendable, Identifiable {
    public let stableKey: String
    public let vehicleJobID: String
    public let date: String
    public let startAt: String
    public let endAt: String
    public let title: String
    public let excluded: Bool
    public let chainedFromPrevious: Bool
    public let skipReason: String?

    public var id: String { stableKey }

    public init(_ trip: EvTripForecast) {
        stableKey = trip.stableKey
        vehicleJobID = trip.vehicleJobId
        date = trip.date
        startAt = trip.startAt
        endAt = trip.endAt
        title = trip.displayTitle
        excluded = trip.excluded
        chainedFromPrevious = trip.chainedFromPrevious
        skipReason = trip.skipReason
    }
}

/// The last forecast and trip list for a site, kept so the page can open without waiting for the network.
public struct EvPlanSnapshot: Codable, Equatable, Sendable {
    /// Saved without `detectedCharge`: that prompt is a live question, not part of the plan.
    public let forecast: EvCalendarForecast
    public let trips: [EvSavedTrip]
    public let savedAt: Date

    public init(forecast: EvCalendarForecast, trips: [EvSavedTrip], savedAt: Date) {
        self.forecast = forecast.savedCopy()
        self.trips = trips
        self.savedAt = savedAt
    }

    /// Whether the car's saved plan can still be shown. A planned charge is good until its window ends. With no
    /// charge, the plan is good for the calendar day (in the home's time zone) on which it was saved.
    public func isUsable(for jobID: String, now: Date) -> Bool {
        forecast.isCurrent(for: jobID, savedAt: savedAt, now: now)
    }
}

extension EvCalendarForecast {
    /// The forecast as it is saved to disk, without the detected-charge prompt. Calendars keep their
    /// `maxRoundTripMiles`: that is the owner's own setting, not a distance derived from any trip or place.
    func savedCopy() -> EvCalendarForecast {
        EvCalendarForecast(
            siteId: siteId, timeZone: timeZone, currencyCode: currencyCode, hasCalendars: hasCalendars,
            subscriptions: subscriptions, lastSyncedAt: lastSyncedAt, syncStatus: syncStatus,
            detectedCharge: nil, vehicles: vehicles, billSummary: billSummary, generatedAt: generatedAt
        )
    }
}

extension EvCalendarForecast {
    /// The moment the car's plan stops being good: its first charge window's end, or with no charge the end of
    /// the calendar day (in the home's time zone) on which it was `savedAt`. Nil for a car with no plan here, or
    /// when the plan's own times can't be read.
    public func planExpiry(for jobID: String, savedAt: Date) -> Date? {
        guard let plan = vehicles.first(where: { $0.vehicleJobId == jobID }) else { return nil }
        if let charge = plan.charge1 { return EvChargeNotificationPlanner.parseISO(charge.endAt) }
        guard let zone = TimeZone(identifier: timeZone) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: savedAt))
    }

    /// Whether the car has a plan here that hasn't expired by `now`.
    public func isCurrent(for jobID: String, savedAt: Date, now: Date) -> Bool {
        planExpiry(for: jobID, savedAt: savedAt).map { $0 > now } ?? false
    }

    /// When the server made this forecast, which is when a loaded plan counts as saved.
    public var generatedDate: Date? { EvChargeNotificationPlanner.parseISO(generatedAt) }
}
