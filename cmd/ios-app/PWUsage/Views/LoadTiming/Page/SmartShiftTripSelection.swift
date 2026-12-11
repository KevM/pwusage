import PWUsageCore

/// The trip picked on the page, by its stable key. It lives in the owner of the page, because the page rebuilds
/// its trips when the width crosses the two-column line and the pick has to survive that.
struct SmartShiftTripSelection: Equatable {
    var tripKey: String?

    /// Picks the trip; tapping the picked trip again lets go of it.
    mutating func tap(_ key: String) {
        tripKey = tripKey == key ? nil : key
    }

    /// Lets go of a trip that is no longer in the list.
    mutating func reconcile(with keys: [String]) {
        if let tripKey, !keys.contains(tripKey) { self.tripKey = nil }
    }

    /// The trips the map should hold: the picked one alone, or all that are shown.
    func framedKeys(shown: [String]) -> [String] {
        guard let tripKey, shown.contains(tripKey) else { return shown }
        return [tripKey]
    }
}

/// Where the map should look for the picked trip, from the stops in memory.
enum SmartShiftTripFraming {
    /// The stops that belong to the shown trips, matched by the shared stable key. Stops for other trips and cars
    /// are left out, and a trip with no stop simply has none here.
    static func stops(for shown: [String], in stops: [EvTransientMapStop]) -> [EvTransientMapStop] {
        let keys = Set(shown)
        return stops.filter { keys.contains($0.id) }
    }

    /// Whether two points are the same place for a map pin: about 50 m apart or less, where pins would cover
    /// each other.
    static func sharePlace(_ first: EvLatLng, _ second: EvLatLng) -> Bool {
        abs(first.latitude - second.latitude) < 0.0005 && abs(first.longitude - second.longitude) < 0.0005
    }

    /// Home and the framed trips' stops, or nil to leave the map alone: no trip has a stop, or the picked trip
    /// has none (the row still highlights, but the map must not move somewhere that isn't its place).
    static func region(
        selection: SmartShiftTripSelection, shown: [String], stops: [EvTransientMapStop], home: EvLatLng?
    ) -> EvMapRegion? {
        let points = Self.stops(for: selection.framedKeys(shown: shown), in: stops)
            .map { EvLatLng(latitude: $0.latitude, longitude: $0.longitude) }
        guard !points.isEmpty else { return nil }
        return EvMapFit.region(home: home, stops: points)
    }
}
