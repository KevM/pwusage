import Foundation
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

    /// The pick to draw on the pins: only a trip that is shown. A pick can outlive its trip while the page isn't
    /// built (a loading page), and a pick that matches no pin would gray every one.
    func pick(among shown: [String]) -> String? {
        tripKey.flatMap { shown.contains($0) ? $0 : nil }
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
    /// each other. Longitude is the shorter way round the globe, scaled by latitude (a degree of longitude is
    /// shorter away from the equator).
    static func sharePlace(_ first: EvLatLng, _ second: EvLatLng) -> Bool {
        let limit = 0.0005
        guard abs(first.latitude - second.latitude) < limit else { return false }
        var longitude = abs(first.longitude - second.longitude).truncatingRemainder(dividingBy: 360)
        if longitude > 180 { longitude = 360 - longitude }
        let scale = cos((first.latitude + second.latitude) / 2 * .pi / 180)
        return longitude * scale < limit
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
