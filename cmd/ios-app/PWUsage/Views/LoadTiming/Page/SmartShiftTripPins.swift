import MapKit
import PWUsageCore
import SwiftUI

/// The pins of a trips map: home and the stops, with the picked trip drawn on top. Shared by the page's map and
/// the full-screen map, so a trip looks the same in both.
@MainActor
enum SmartShiftTripPins {
    /// What each stop is drawn as. With nothing in focus every trip is a pin. Otherwise only the trips in focus
    /// are, and the rest are small dots, which keep their place on the map without competing.
    struct Layers: Equatable {
        var pins: [EvTransientMapStop] = []
        var dots: [EvTransientMapStop] = []
        var picked: EvTransientMapStop?
        var showsHome = false

        /// `focus` holds the keys of the trips in focus, or nil for all of them, which is also what a focus with no
        /// stop on the map gets. `pick` is the one picked trip.
        ///
        /// MapKit draws its own pins above custom annotations, so a pin at the picked trip's place (another trip,
        /// or home) is left out and the picked trip is drawn there as an annotation, which MapKit doesn't thin out
        /// where pins collide. A trip at home is not drawn over the Home pin, which would otherwise carry its
        /// name, and a dot is left out where a pin already stands.
        init(stops: [EvTransientMapStop], home: EvLatLng?, focus: Set<String>?, pick: String?) {
            func isTaken(_ stop: EvTransientMapStop, by others: [EvTransientMapStop]) -> Bool {
                others.contains { SmartShiftTripFraming.sharePlace(Self.place($0), Self.place(stop)) }
            }
            let focus = focus.flatMap { $0.isDisjoint(with: stops.map(\.id)) ? nil : $0 }
            picked = stops.first { $0.id == pick }
            let pickedOnly = picked.map { [$0] } ?? []
            showsHome = home.map { home in
                !pickedOnly.contains { SmartShiftTripFraming.sharePlace(Self.place($0), home) }
            } ?? false
            let away = stops.filter { stop in
                stop.id != pick && !(home.map { SmartShiftTripFraming.sharePlace(Self.place(stop), $0) } ?? false)
                    && !isTaken(stop, by: pickedOnly)
            }
            pins = away.filter { focus?.contains($0.id) ?? true }
            if let focus {
                dots = away.filter { !focus.contains($0.id) && !isTaken($0, by: pins) }
            }
        }

        private static func place(_ stop: EvTransientMapStop) -> EvLatLng {
            EvLatLng(latitude: stop.latitude, longitude: stop.longitude)
        }
    }

    @MapContentBuilder
    static func content(
        stops: [EvTransientMapStop], home: EvLatLng?, focus: Set<String>?, pick: String?
    ) -> some MapContent {
        let layers = Layers(stops: stops, home: home, focus: focus, pick: pick)
        ForEach(layers.dots) { stop in
            Annotation(stop.title, coordinate: coordinate(stop.latitude, stop.longitude)) { OtherTripDot() }
                .annotationTitles(.hidden)
        }
        if let home, layers.showsHome {
            Marker("Home", systemImage: "house.fill", coordinate: coordinate(home.latitude, home.longitude))
                .tint(.gray)
        }
        ForEach(layers.pins) { stop in
            Marker(stop.title, systemImage: "car.fill", coordinate: coordinate(stop.latitude, stop.longitude))
                .tint(Color.emphasis)
        }
        if let stop = layers.picked {
            Annotation(stop.title, coordinate: coordinate(stop.latitude, stop.longitude), anchor: .bottom) {
                PickedPin()
            }
            .annotationTitles(.visible)
        }
    }

    static func coordinate(_ latitude: Double, _ longitude: Double) -> CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }
}

/// The picked trip's pin: the emphasis color with a white ring, a little larger than the others.
private struct PickedPin: View {
    var body: some View {
        Image(systemName: "car.fill")
            // A fixed size: the circle doesn't grow with text, so the glyph mustn't either.
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(Color.onEmphasis)
            .frame(width: 36, height: 36)
            .background(Color.emphasis, in: Circle())
            .overlay(Circle().stroke(.white, lineWidth: 2))
            .shadow(radius: 2)
    }
}

/// A trip outside the day or trip in focus: still on the map, but quiet.
private struct OtherTripDot: View {
    var body: some View {
        Circle()
            .fill(.gray)
            .frame(width: 10, height: 10)
            .overlay(Circle().stroke(.white, lineWidth: 1.5))
            .opacity(0.75)
    }
}
